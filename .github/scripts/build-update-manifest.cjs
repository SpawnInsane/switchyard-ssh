#!/usr/bin/env node
// Compose the Tauri updater manifest (`latest.json`) from signed installer artifacts.
//
// Usage: node build-update-manifest.cjs <release-tag> <artifacts-directory> <output-file>
//
// The release workflows publish this file with every release. The app reads the
// stable channel from `releases/latest/download/latest.json` and the pre-release
// channel from `releases/download/<tag>/latest.json`.

const fs = require("node:fs");
const path = require("node:path");

const repository = process.env.GITHUB_REPOSITORY || "SpawnInsane/switchyard-ssh";

// Updater platform keys are limited to the bundles Tauri supports for updates.
const artifacts = [
  { pattern: /-setup\.exe$/i, platforms: ["windows-x86_64"] },
  { pattern: /\.app\.tar\.gz$/i, platforms: ["darwin-x86_64", "darwin-aarch64"] },
  { pattern: /\.AppImage$/i, platforms: ["linux-x86_64"] },
];

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

const [tag, directory, output] = process.argv.slice(2);
if (!tag || !directory || !output) {
  fail("usage: build-update-manifest.cjs <release-tag> <artifacts-directory> <output-file>");
}

const version = tag.replace(/^v/, "");
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  fail(`release tag ${tag} is not a semantic version`);
}
if (!fs.existsSync(directory)) {
  fail(`artifact directory ${directory} does not exist`);
}

const files = fs.readdirSync(directory).filter((name) => fs.statSync(path.join(directory, name)).isFile());
const platforms = {};

for (const artifact of artifacts) {
  const name = files.find((candidate) => artifact.pattern.test(candidate) && !candidate.endsWith(".sig"));
  if (!name) continue;
  const signature = `${name}.sig`;
  if (!files.includes(signature)) {
    fail(`missing updater signature for ${name}`);
  }
  const entry = {
    signature: fs.readFileSync(path.join(directory, signature), "utf8").trim(),
    url: `https://github.com/${repository}/releases/download/${tag}/${encodeURIComponent(name)}`,
  };
  for (const platform of artifact.platforms) {
    platforms[platform] = entry;
  }
}

if (!Object.keys(platforms).length) {
  fail("no signed updater artifacts were found");
}

const manifest = {
  version,
  pub_date: new Date().toISOString(),
  platforms,
};
fs.writeFileSync(output, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`wrote ${output} for ${version} (${Object.keys(platforms).join(", ")})`);
