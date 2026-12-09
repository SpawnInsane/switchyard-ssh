// Run with: node .github/scripts/check-branch-flow.test.cjs
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const script = path.join(__dirname, "check-branch-flow.sh");
const repo = "SpawnInsane/switchyard-ssh";

// Windows does not always expose `bash` on the PATH that Node sees.
function findBash() {
  const candidates = process.env.BASH_BIN ? [process.env.BASH_BIN] : ["bash"];
  if (process.platform === "win32") {
    candidates.push("C:/Program Files/Git/bin/bash.exe", "C:/Program Files/Git/usr/bin/bash.exe");
  }
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ["-c", "exit 0"]);
    if (!probe.error) return candidate;
  }
  throw new Error("bash was not found; set BASH_BIN to its path");
}

const bash = findBash();

function check(base, head, headRepo = repo) {
  const result = spawnSync(bash, [script, base, head, headRepo], {
    encoding: "utf8",
    env: { ...process.env, BASE_REPO: repo },
  });
  return { code: result.status, output: `${result.stdout}${result.stderr}` };
}

const allowed = [
  ["develop", "feature/settings-import"],
  ["develop", "renovate/all-minor-patch"],
  ["develop", "my-branch", "someone/fork"],
  ["pre-release", "develop"],
  ["main", "pre-release"],
];
for (const [base, head, headRepo] of allowed) {
  const result = check(base, head, headRepo);
  assert.equal(result.code, 0, `${head} -> ${base} should be allowed: ${result.output}`);
}

const rejected = [
  ["develop", "pre-release"],
  ["develop", "main"],
  ["pre-release", "feature/settings-import"],
  ["pre-release", "main"],
  ["pre-release", "develop", "someone/fork"],
  ["main", "develop"],
  ["main", "feature/settings-import"],
  ["main", "pre-release", "someone/fork"],
  ["release", "develop"],
];
for (const [base, head, headRepo] of rejected) {
  const result = check(base, head, headRepo);
  assert.equal(result.code, 1, `${head} -> ${base} should be rejected: ${result.output}`);
  assert.match(result.output, /::error::/);
}

// Missing inputs fail closed instead of silently passing.
const missing = spawnSync(bash, [script], { encoding: "utf8", env: { ...process.env, BASE_REF: "", HEAD_REF: "" } });
assert.equal(missing.status, 1);

console.log("check-branch-flow tests passed");
