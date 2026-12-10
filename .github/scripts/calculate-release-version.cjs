const { execFileSync } = require("node:child_process");
const { appendFileSync, existsSync, readFileSync } = require("node:fs");

function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value);
  if (!match) {
    return null;
  }
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

function parseReleaseCandidate(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)-rc\.(\d+)$/.exec(value);
  if (!match) {
    return null;
  }
  return {
    version: { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) },
    number: Number(match[4]),
    tag: value,
  };
}

function compareVersions(left, right) {
  return left.major - right.major || left.minor - right.minor || left.patch - right.patch;
}

function formatVersion(version) {
  return `${version.major}.${version.minor}.${version.patch}`;
}

function findLatestStableTag(tags) {
  return tags
    .map((tag) => ({ tag, version: parseVersion(tag) }))
    .filter(({ version }) => version !== null)
    .sort((left, right) => compareVersions(right.version, left.version))[0] || null;
}

function findLatestReleaseCandidate(mergedTags, stableVersion) {
  return mergedTags
    .map(parseReleaseCandidate)
    .filter((candidate) => candidate && compareVersions(candidate.version, stableVersion) > 0)
    .sort((left, right) => compareVersions(right.version, left.version) || right.number - left.number)[0] || null;
}

const BUMP_RANK = { patch: 1, minor: 2, major: 3 };

function commitBump(message) {
  const header = message.split(/\r?\n/, 1)[0];
  const conventional = /^([a-z][a-z0-9-]*)(?:\([^\r\n)]+\))?(!)?:/.exec(header);
  if ((conventional && conventional[2] === "!") || /(^|\r?\n)BREAKING(?: CHANGE|-CHANGE):/m.test(message)) {
    return "major";
  }
  if (!conventional) {
    return null;
  }
  if (conventional[1] === "feat") {
    return "minor";
  }
  return conventional[1] === "fix" ? "patch" : null;
}

function detectBump(messages) {
  let bump = null;
  for (const message of messages) {
    const candidate = commitBump(message);
    if (candidate && (!bump || BUMP_RANK[candidate] > BUMP_RANK[bump])) {
      bump = candidate;
    }
  }
  return bump;
}

function requiredBump(messages) {
  return detectBump(messages) || "patch";
}

function capMajorBump(bump) {
  return bump === "major" ? "minor" : bump;
}

function incrementVersion(version, bump) {
  if (bump === "major") {
    return { major: version.major + 1, minor: 0, patch: 0 };
  }
  if (bump === "minor") {
    return { major: version.major, minor: version.minor + 1, patch: 0 };
  }
  return { major: version.major, minor: version.minor, patch: version.patch + 1 };
}

function parseRequestedMajor(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const text = String(value).trim();
  if (!/^[1-9]\d*$/.test(text)) {
    throw new Error(".github/release-major-version must contain a positive integer");
  }
  return Number(text);
}

function buildReleasePlan({ tags, mergedTags, messages, incomingMessages = [], channel, requestedMajor = null }) {
  if (channel !== "stable" && channel !== "rc") {
    throw new Error(`unsupported release channel: ${channel}`);
  }

  const latestStable = findLatestStableTag(tags);
  const stableVersion = latestStable ? latestStable.version : { major: 0, minor: 0, patch: 0 };
  const explicitMajor = parseRequestedMajor(requestedMajor);
  const requestedMajorVersion = explicitMajor && explicitMajor > stableVersion.major
    ? { major: explicitMajor, minor: 0, patch: 0 }
    : null;
  const conventionalBump = requiredBump(messages);
  const automaticBump = capMajorBump(conventionalBump);
  const previousCandidate = findLatestReleaseCandidate(mergedTags, stableVersion);
  let nextStable = requestedMajorVersion || incrementVersion(stableVersion, automaticBump);
  // The version of the newest release candidate is already what the release
  // being promoted will be called; never publish a lower stable version than
  // the candidate users are already running.
  if (previousCandidate && compareVersions(previousCandidate.version, nextStable) > 0) {
    nextStable = previousCandidate.version;
  }
  const nextStableText = formatVersion(nextStable);

  if (channel === "stable") {
    return {
      channel,
      latestStableTag: latestStable ? latestStable.tag : "",
      previousTag: latestStable ? latestStable.tag : "",
      stableVersion: nextStableText,
      newVersion: nextStableText,
      newTag: `v${nextStableText}`,
      rcNumber: "",
      releaseName: `Release v${nextStableText}`,
    };
  }

  let baseVersion = nextStable;
  let rcNumber = 1;
  if (previousCandidate) {
    // A commit merged after the previous candidate that asks for a version
    // bump starts a new candidate line at rc.1 instead of incrementing the
    // existing candidate's number: rc.2 + feat becomes X.(Y+1).0-rc.1, rc.2 +
    // fix becomes X.Y.(Z+1)-rc.1. Merges without a bump-worthy commit (for
    // example a chore or a re-run on the tagged revision) keep the line and
    // only raise the candidate number.
    const incomingBump = capMajorBump(detectBump(incomingMessages));
    const candidateBase = incomingBump
      ? incrementVersion(previousCandidate.version, incomingBump)
      : previousCandidate.version;
    if (compareVersions(candidateBase, baseVersion) > 0) {
      baseVersion = candidateBase;
    }
    if (compareVersions(baseVersion, previousCandidate.version) === 0) {
      rcNumber = previousCandidate.number + 1;
    }
  }
  const baseText = formatVersion(baseVersion);
  const newVersion = `${baseText}-rc.${rcNumber}`;

  return {
    channel,
    latestStableTag: latestStable ? latestStable.tag : "",
    previousTag: previousCandidate ? previousCandidate.tag : latestStable ? latestStable.tag : "",
    stableVersion: baseText,
    newVersion,
    newTag: `v${newVersion}`,
    rcNumber: String(rcNumber),
    releaseName: `Release v${baseText} RC${rcNumber}`,
  };
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function revisionMessages(range) {
  return git(["log", range, "--format=%B%x00"])
    .split("\0")
    .map((message) => message.trim())
    .filter(Boolean);
}

function writeOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
  }
}

function main() {
  const channelArgument = process.argv.find((argument) => argument.startsWith("--channel="));
  const channel = channelArgument ? channelArgument.slice("--channel=".length) : "";
  const tags = git(["tag", "--list"]).split(/\r?\n/).filter(Boolean);
  const mergedTags = git(["tag", "--merged", "HEAD"]).split(/\r?\n/).filter(Boolean);
  const latestStable = findLatestStableTag(tags);
  const stableVersion = latestStable ? latestStable.version : { major: 0, minor: 0, patch: 0 };
  const messages = revisionMessages(latestStable ? `${latestStable.tag}..HEAD` : "HEAD");
  const previousCandidate = findLatestReleaseCandidate(mergedTags, stableVersion);
  const incomingMessages = previousCandidate ? revisionMessages(`${previousCandidate.tag}..HEAD`) : [];
  const majorVersionFile = ".github/release-major-version";
  const requestedMajor = existsSync(majorVersionFile) ? readFileSync(majorVersionFile, "utf8") : null;
  const plan = buildReleasePlan({ tags, mergedTags, messages, incomingMessages, channel, requestedMajor });

  for (const [name, value] of Object.entries({
    latest_stable_tag: plan.latestStableTag,
    previous_tag: plan.previousTag,
    stable_version: plan.stableVersion,
    new_version: plan.newVersion,
    new_tag: plan.newTag,
    rc_number: plan.rcNumber,
    release_name: plan.releaseName,
  })) {
    writeOutput(name, value);
  }
  process.stdout.write(`${JSON.stringify(plan)}\n`);
}

module.exports = {
  buildReleasePlan,
  compareVersions,
  detectBump,
  findLatestReleaseCandidate,
  findLatestStableTag,
  incrementVersion,
  parseReleaseCandidate,
  parseRequestedMajor,
  parseVersion,
  requiredBump,
};

if (require.main === module) {
  main();
}
