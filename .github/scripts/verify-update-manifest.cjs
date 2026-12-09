#!/usr/bin/env node
// Verify that the updater manifest points at assets that actually exist.
//
// The release action uploads installer files and lets GitHub normalise their
// names (spaces become dots), which previously left latest.json pointing at
// 404 URLs. This check fails the release job when any platform URL is missing
// or the manifest version does not match the release tag.
//
// Usage: node verify-update-manifest.cjs <manifest-path> [release-tag]

const { readFileSync } = require("node:fs");

const [manifestPath, tag] = process.argv.slice(2);
if (!manifestPath) {
  console.error("usage: verify-update-manifest.cjs <manifest-path> [release-tag]");
  process.exit(1);
}

let manifest;
try {
  manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
} catch (error) {
  console.error(`Cannot read ${manifestPath}: ${error.message}`);
  process.exit(1);
}

const problems = [];
if (typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version)) {
  problems.push(`manifest version is invalid: ${JSON.stringify(manifest.version)}`);
} else if (tag && manifest.version !== tag.replace(/^v/, "")) {
  problems.push(`manifest version ${manifest.version} does not match tag ${tag}`);
}
const platforms = manifest.platforms && typeof manifest.platforms === "object" ? Object.entries(manifest.platforms) : [];
if (!platforms.length) {
  problems.push("manifest lists no platforms");
}
for (const [platform, entry] of platforms) {
  if (typeof entry?.signature !== "string" || entry.signature.length < 32) {
    problems.push(`${platform} has no usable signature`);
  }
  if (typeof entry?.url !== "string" || !entry.url.startsWith("https://github.com/")) {
    problems.push(`${platform} has an unexpected url: ${entry?.url}`);
  }
}

async function main() {
  const urls = new Map(platforms.map(([platform, entry]) => [entry.url, platform]));
  for (const [url, platform] of urls) {
    if (typeof url !== "string") continue;
    const response = await fetch(url, { headers: { Range: "bytes=0-0" }, redirect: "follow" });
    if (!response.ok) {
      problems.push(`${platform} asset is not downloadable (${response.status}): ${url}`);
      continue;
    }
    const signatureResponse = await fetch(`${url}.sig`, { headers: { Range: "bytes=0-0" }, redirect: "follow" });
    if (!signatureResponse.ok) {
      problems.push(`${platform} signature asset is not downloadable (${signatureResponse.status}): ${url}.sig`);
    }
    console.log(`${platform}: ${response.status} ${url.split("/").pop()}`);
  }

  if (problems.length) {
    for (const problem of problems) console.error(`::error::${problem}`);
    process.exit(1);
  }
  console.log(`Update manifest for ${manifest.version} points at ${urls.size} live asset(s).`);
}

main().catch((error) => {
  console.error(`Manifest verification failed: ${error.message}`);
  process.exit(1);
});
