// Run with: node .github/scripts/build-update-manifest.test.cjs
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const script = path.join(__dirname, "build-update-manifest.cjs");
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "switchyard-manifest-"));
const artifacts = path.join(workspace, "installers");
fs.mkdirSync(artifacts);

const write = (name, body) => fs.writeFileSync(path.join(artifacts, name), body);
write("Switchyard SSH_0.2.0_x64-setup.exe", "installer");
write("Switchyard SSH_0.2.0_x64-setup.exe.sig", "windows-signature\n");
write("Switchyard SSH.app.tar.gz", "bundle");
write("Switchyard SSH.app.tar.gz.sig", "mac-signature\n");
write("Switchyard SSH_0.2.0_amd64.AppImage", "appimage");
write("Switchyard SSH_0.2.0_amd64.AppImage.sig", "linux-signature\n");
write("Switchyard SSH_0.2.0_amd64.AppImage", "appimage");

const output = path.join(workspace, "latest.json");
execFileSync(process.execPath, [script, "v0.2.0-rc.1", artifacts, output], { stdio: "pipe" });
const manifest = JSON.parse(fs.readFileSync(output, "utf8"));

assert.equal(manifest.version, "0.2.0-rc.1");
assert.ok(Number.isFinite(Date.parse(manifest.pub_date)));
assert.deepEqual(Object.keys(manifest.platforms).sort(), ["darwin-aarch64", "darwin-x86_64", "linux-x86_64", "windows-x86_64"]);
assert.equal(manifest.platforms["windows-x86_64"].signature, "windows-signature");
assert.match(
  manifest.platforms["windows-x86_64"].url,
  /^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/v0\.2\.0-rc\.1\/Switchyard%20SSH_0\.2\.0_x64-setup\.exe$/,
);
assert.equal(manifest.platforms["darwin-x86_64"].url, manifest.platforms["darwin-aarch64"].url);

// A missing signature must stop the release instead of publishing an unverifiable update.
fs.rmSync(path.join(artifacts, "Switchyard SSH_0.2.0_amd64.AppImage.sig"));
assert.throws(() => execFileSync(process.execPath, [script, "v0.2.0", artifacts, output], { stdio: "pipe" }));

// Only drafts/stable tags without artifacts must fail loudly as well.
assert.throws(() => execFileSync(process.execPath, [script, "nightly", artifacts, output], { stdio: "pipe" }));
assert.throws(() => execFileSync(process.execPath, [script, "v0.2.0", path.join(workspace, "missing"), output], { stdio: "pipe" }));

fs.rmSync(workspace, { recursive: true, force: true });
console.log("build-update-manifest tests passed");
