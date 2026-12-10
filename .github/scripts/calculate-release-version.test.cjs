const assert = require("node:assert/strict");
const {
  buildReleasePlan,
  detectBump,
  findLatestReleaseCandidate,
  findLatestStableTag,
  parseRequestedMajor,
  requiredBump,
} = require("./calculate-release-version.cjs");

assert.equal(findLatestStableTag(["v0.2.9", "v0.10.0", "v0.10.1-rc.1"]).tag, "v0.10.0");
assert.equal(requiredBump(["fix: correct behavior"]), "patch");
assert.equal(requiredBump(["fix: correct behavior", "feat(ui): add filters"]), "minor");
assert.equal(requiredBump(["feat(api)!: replace response"]), "major");
assert.equal(requiredBump(["feat(api): replace response\n\nBREAKING CHANGE: response fields changed"]), "major");
assert.equal(requiredBump(["chore: refresh lockfile"]), "patch");
assert.equal(detectBump(["chore: refresh lockfile", "docs: explain setup"]), null);
assert.equal(detectBump([]), null);
assert.equal(detectBump(["fix: correct behavior", "feat(ui): add filters"]), "minor");
assert.equal(parseRequestedMajor("2\n"), 2);
assert.equal(parseRequestedMajor(""), null);
assert.throws(() => parseRequestedMajor("v2.0.0"), /positive integer/);

assert.equal(
  findLatestReleaseCandidate(["v0.2.1", "v0.3.0-rc.2", "v0.4.0-rc.1"], { major: 0, minor: 2, patch: 1 }).tag,
  "v0.4.0-rc.1",
);

const cappedBreakingCandidate = buildReleasePlan({
  tags: ["v0.2.1"],
  mergedTags: ["v0.2.1"],
  messages: ["feat(api)!: replace response"],
  channel: "rc",
});
assert.equal(cappedBreakingCandidate.newTag, "v0.3.0-rc.1");

const explicitMajorCandidate = buildReleasePlan({
  tags: ["v0.2.1"],
  mergedTags: ["v0.2.1"],
  messages: ["fix: prepare milestone"],
  channel: "rc",
  requestedMajor: "1",
});
assert.equal(explicitMajorCandidate.newTag, "v1.0.0-rc.1");

const completedMajorRequest = buildReleasePlan({
  tags: ["v1.0.0"],
  mergedTags: ["v1.0.0"],
  messages: ["fix: start the next cycle"],
  channel: "stable",
  requestedMajor: "1",
});
assert.equal(completedMajorRequest.newTag, "v1.0.1");

const firstCandidate = buildReleasePlan({
  tags: ["v0.2.1"],
  mergedTags: ["v0.2.1"],
  messages: ["fix: correct behavior"],
  channel: "rc",
});
assert.equal(firstCandidate.newTag, "v0.2.2-rc.1");
assert.equal(firstCandidate.previousTag, "v0.2.1");

const unchangedCandidate = buildReleasePlan({
  tags: ["v0.2.1", "v0.2.2-rc.1"],
  mergedTags: ["v0.2.1", "v0.2.2-rc.1"],
  messages: ["fix: correct behavior"],
  channel: "rc",
});
assert.equal(unchangedCandidate.newTag, "v0.2.2-rc.2");
assert.equal(unchangedCandidate.previousTag, "v0.2.2-rc.1");

// A feat merged after rc.2 escalates the candidate line and resets the number.
const minorEscalation = buildReleasePlan({
  tags: ["v0.2.1", "v0.3.0-rc.1", "v0.3.0-rc.2"],
  mergedTags: ["v0.2.1", "v0.3.0-rc.1", "v0.3.0-rc.2"],
  messages: ["feat: add capability"],
  incomingMessages: ["feat: add capability"],
  channel: "rc",
});
assert.equal(minorEscalation.newTag, "v0.4.0-rc.1");
assert.equal(minorEscalation.previousTag, "v0.3.0-rc.2");
assert.equal(minorEscalation.releaseName, "Release v0.4.0 RC1");

// A fix merged after rc.2 bumps the patch component and resets the number.
const patchEscalation = buildReleasePlan({
  tags: ["v0.2.1", "v0.3.0-rc.1", "v0.3.0-rc.2"],
  mergedTags: ["v0.2.1", "v0.3.0-rc.1", "v0.3.0-rc.2"],
  messages: ["feat: add capability", "fix: correct behavior"],
  incomingMessages: ["fix: correct behavior"],
  channel: "rc",
});
assert.equal(patchEscalation.newTag, "v0.3.1-rc.1");
assert.equal(patchEscalation.previousTag, "v0.3.0-rc.2");
assert.equal(patchEscalation.releaseName, "Release v0.3.1 RC1");

// Breaking changes still never select a major version: they cap at minor.
const breakingEscalation = buildReleasePlan({
  tags: ["v0.2.1", "v0.3.0-rc.2"],
  mergedTags: ["v0.2.1", "v0.3.0-rc.2"],
  messages: ["feat(api)!: replace response"],
  incomingMessages: ["feat(api)!: replace response\n\nBREAKING CHANGE: response fields changed"],
  channel: "rc",
});
assert.equal(breakingEscalation.newTag, "v0.4.0-rc.1");

// Commits that do not require a bump keep the candidate line going.
const nonBumpMerge = buildReleasePlan({
  tags: ["v0.2.1", "v0.3.0-rc.2"],
  mergedTags: ["v0.2.1", "v0.3.0-rc.2"],
  messages: ["feat: add capability", "chore: refresh lockfile"],
  incomingMessages: ["chore: refresh lockfile"],
  channel: "rc",
});
assert.equal(nonBumpMerge.newTag, "v0.3.0-rc.3");

// The newest candidate line wins even when an older line has a higher number.
const newerLineEscalation = buildReleasePlan({
  tags: ["v0.2.1", "v0.3.0-rc.2", "v0.4.0-rc.1"],
  mergedTags: ["v0.2.1", "v0.3.0-rc.2", "v0.4.0-rc.1"],
  messages: ["feat: first capability", "feat: second capability", "fix: correct behavior"],
  incomingMessages: ["fix: correct behavior"],
  channel: "rc",
});
assert.equal(newerLineEscalation.newTag, "v0.4.1-rc.1");
assert.equal(newerLineEscalation.previousTag, "v0.4.0-rc.1");

const resetCandidate = buildReleasePlan({
  tags: ["v0.2.2-rc.1", "v0.3.0-rc.2", "v0.3.0"],
  mergedTags: ["v0.2.2-rc.1", "v0.3.0-rc.2"],
  messages: ["fix: start the next cycle"],
  channel: "rc",
});
assert.equal(resetCandidate.newTag, "v0.3.1-rc.1");
assert.equal(resetCandidate.previousTag, "v0.3.0");

const stableRelease = buildReleasePlan({
  tags: ["v0.2.1", "v0.2.2-rc.1", "v0.3.0-rc.2"],
  mergedTags: ["v0.2.1", "v0.2.2-rc.1", "v0.3.0-rc.2"],
  messages: ["fix: correct behavior", "feat: add capability"],
  channel: "stable",
});
assert.equal(stableRelease.newTag, "v0.3.0");
assert.equal(stableRelease.previousTag, "v0.2.1");

// A stable promotion publishes the escalated candidate's version instead of
// falling back to the bump computed from the last stable tag.
const escalatedStableRelease = buildReleasePlan({
  tags: ["v0.2.1", "v0.2.2-rc.1", "v0.3.0-rc.2", "v0.3.1-rc.1"],
  mergedTags: ["v0.2.1", "v0.2.2-rc.1", "v0.3.0-rc.2", "v0.3.1-rc.1"],
  messages: ["feat: add capability", "fix: correct behavior"],
  channel: "stable",
});
assert.equal(escalatedStableRelease.newTag, "v0.3.1");
assert.equal(escalatedStableRelease.newVersion, "0.3.1");

console.log("release version tests passed");
