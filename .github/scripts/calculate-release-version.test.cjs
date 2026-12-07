const assert = require("node:assert/strict");
const {
  buildReleasePlan,
  findLatestStableTag,
  parseRequestedMajor,
  requiredBump,
} = require("./calculate-release-version.cjs");

assert.equal(findLatestStableTag(["v0.2.9", "v0.10.0", "v0.10.1-rc.1"]).tag, "v0.10.0");
assert.equal(requiredBump(["fix: correct behavior"]), "patch");
assert.equal(requiredBump(["fix: correct behavior", "feat(ui): add filters"]), "minor");
assert.equal(requiredBump(["feat(api)!: replace response"]), "major");
assert.equal(requiredBump(["feat(api): replace response\n\nBREAKING CHANGE: response fields changed"]), "major");
assert.equal(parseRequestedMajor("2\n"), 2);
assert.equal(parseRequestedMajor(""), null);
assert.throws(() => parseRequestedMajor("v2.0.0"), /positive integer/);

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

const escalatedCandidate = buildReleasePlan({
  tags: ["v0.2.1", "v0.2.2-rc.1"],
  mergedTags: ["v0.2.1", "v0.2.2-rc.1"],
  messages: ["fix: correct behavior", "feat: add capability"],
  channel: "rc",
});
assert.equal(escalatedCandidate.newTag, "v0.3.0-rc.2");
assert.equal(escalatedCandidate.previousTag, "v0.2.2-rc.1");
assert.equal(escalatedCandidate.releaseName, "Release v0.3.0 RC2");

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

console.log("release version tests passed");
