// Run with: node .github/scripts/ai-review.test.cjs
const assert = require("node:assert/strict");
const { alreadyReviewed, buildReviewBody, normalizeVerdict, parseReview } = require("./ai-review.cjs");

// A clean JSON answer.
const clean = parseReview(JSON.stringify({
  verdict: "request_changes",
  summary: "The retry loop can spin forever.",
  blocking: [{ file: "src/ssh.ts", line: 42, title: "Unbounded retry", detail: "The loop never clears the counter." }],
  notes: ["Add a test for the timeout path."],
}));
assert.equal(clean.verdict, "request_changes");
assert.equal(clean.summary, "The retry loop can spin forever.");
assert.equal(clean.blocking.length, 1);
assert.equal(clean.blocking[0].file, "src/ssh.ts");
assert.equal(clean.blocking[0].line, 42);
assert.deepEqual(clean.notes, ["Add a test for the timeout path."]);

// Fenced JSON, as models often return it.
const fenced = parseReview("Here is the review:\n```json\n{\"verdict\":\"comment\",\"summary\":\"Looks fine.\",\"blocking\":[],\"notes\":[]}\n```\n");
assert.equal(fenced.verdict, "comment");
assert.equal(fenced.summary, "Looks fine.");

// Prose around the object.
const prose = parseReview('Verdict follows. {"verdict":"comment","summary":"Minor.","blocking":[]} Done.');
assert.equal(prose.verdict, "comment");
assert.equal(prose.summary, "Minor.");

// Malformed output degrades to a comment instead of blocking a merge.
const malformed = parseReview("I could not produce JSON, but the diff looks risky near line 12.");
assert.equal(malformed.verdict, "comment");
assert.equal(malformed.blocking.length, 0);
assert.match(malformed.summary, /risky/);

// Unknown verdicts are treated as comments.
assert.equal(normalizeVerdict("REQUEST_CHANGES"), "request_changes");
assert.equal(normalizeVerdict("approve"), "comment");
assert.equal(normalizeVerdict(undefined), "comment");

// Duplicate-run detection is keyed on the reviewed commit.
const reviews = [
  { id: 1, state: "CHANGES_REQUESTED", user: { login: "github-actions[bot]" }, body: "<!-- switchyard-ai-review -->\n<!-- sha: abc123 -->\nbody" },
  { id: 2, state: "COMMENTED", user: { login: "SpawnInsane" }, body: "<!-- switchyard-ai-review -->\n<!-- sha: def456 -->" },
];
assert.equal(alreadyReviewed(reviews, "abc123"), true);
assert.equal(alreadyReviewed(reviews, "def456"), false, "human reviews do not count as the bot's");
assert.equal(alreadyReviewed(reviews, "zzz999"), false);
assert.equal(alreadyReviewed([], "abc123"), false);

// The review body carries the marker, the commit and every finding.
const body = buildReviewBody({
  review: clean,
  model: "openrouter/auto",
  sha: "abc123",
  truncated: true,
});
assert.match(body, /<!-- switchyard-ai-review -->/);
assert.match(body, /<!-- sha: abc123 -->/);
assert.match(body, /changes requested/);
assert.match(body, /`src\/ssh\.ts:42`/);
assert.match(body, /Unbounded retry/);
assert.match(body, /Add a test for the timeout path/);
assert.match(body, /truncated diff/);

console.log("ai-review tests passed");
