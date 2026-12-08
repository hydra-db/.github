const assert = require("node:assert/strict");
const test = require("node:test");
const staleLabels = require("./stale-labels.cjs");
const { buildContext } = require("./triage-collect.cjs");
const { commentFor, plan, referencedNumbers } = require("./triage-apply.cjs");
const { fake } = require("./fake-github.cjs");

const { hasOpenPr, labelChanges, lastHumanCommenter, waitsForPush } = staleLabels;
const DISCORD = "If you think we closed this by mistake, tell us in #pr-discussion on Discord (https://discord.gg/HcBKJHXmnu).";

/** Make an issue node as ISSUES_QUERY returns it.
 * @param o (object): the fields to change from the defaults.
 * @return (object): the node.
 */
const issue = ({ number = 1, author = "reporter", labels = [], assignees = [], prs = [], comments = [] } = {}) => ({
  number,
  author: { login: author },
  labels: { nodes: labels.map((name) => ({ name })) },
  assignees: { nodes: assignees.map((login) => ({ login })) },
  closedByPullRequestsReferences: { nodes: prs },
  comments: { nodes: comments.map(([login, body = "text", kind = "User"]) => ({ body, author: { login, __typename: kind } })) },
});

test("has-open-pr needs an approved issue and an open PR from an assignee", () => {
  const pr = { state: "OPEN", author: { login: "dev" } };
  assert.equal(hasOpenPr(issue({ labels: ["approved-for-pr"], assignees: ["dev"], prs: [pr] })), true);
  assert.equal(hasOpenPr(issue({ labels: [], assignees: ["dev"], prs: [pr] })), false);
  assert.equal(hasOpenPr(issue({ labels: ["approved-for-pr"], assignees: ["other"], prs: [pr] })), false);
  assert.equal(hasOpenPr(issue({ labels: ["approved-for-pr"], assignees: ["dev"], prs: [] })), false);
});

test("the last human commenter skips bots and slash commands", () => {
  assert.equal(lastHumanCommenter(issue({ comments: [["boss"], ["bot", "hi", "Bot"]] })), "boss");
  assert.equal(lastHumanCommenter(issue({ comments: [["reporter"], ["boss", "/approved"]] })), "reporter");
  assert.equal(lastHumanCommenter(issue()), null);
});

test("changes-requested is set only when no commit came after the request", () => {
  const pr = (review, commit) => ({
    latestOpinionatedReviews: { nodes: review ? [{ state: "CHANGES_REQUESTED", submittedAt: review }] : [] },
    commits: { nodes: [{ commit: { committedDate: commit } }] },
  });
  assert.equal(waitsForPush(pr("2026-12-05T00:00:00Z", "2026-12-04T00:00:00Z")), true);
  assert.equal(waitsForPush(pr("2026-12-05T00:00:00Z", "2026-12-06T00:00:00Z")), false);
  assert.equal(waitsForPush(pr(null, "2026-12-06T00:00:00Z")), false);
});

test("labelChanges adds and removes only what differs", () => {
  assert.deepEqual(labelChanges([{ name: "a" }], { a: true, b: true, c: false }), { add: ["b"], remove: [] });
  assert.deepEqual(labelChanges([{ name: "a" }, { name: "c" }], { a: false, c: true }), { add: [], remove: ["a"] });
});

test("the label pass marks issues that wait for the author and PRs that wait for a push", async () => {
  const issues = [
    issue({ number: 1, comments: [["reporter"], ["boss"]] }),
    issue({ number: 2, comments: [["boss"], ["reporter"]], labels: ["waiting-for-author"] }),
    issue({ number: 3, author: "boss", comments: [["boss"]] }),
    issue({ number: 4, labels: ["approved-for-pr"], assignees: ["dev"], prs: [{ state: "OPEN", author: { login: "dev" } }] }),
  ];
  const prs = [
    {
      number: 9,
      labels: { nodes: [] },
      latestOpinionatedReviews: { nodes: [{ state: "CHANGES_REQUESTED", submittedAt: "2026-12-05T00:00:00Z" }] },
      commits: { nodes: [{ commit: { committedDate: "2026-12-04T00:00:00Z" } }] },
    },
  ];
  const page = (nodes) => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });
  const f = fake({
    perms: { boss: "write" },
    graphql: async (q) => ({ repository: q.includes("pullRequests") ? { pullRequests: page(prs) } : { issues: page(issues) } }),
  });
  await staleLabels(f);
  assert.deepEqual(f.seen.labels, [
    { number: 1, labels: ["waiting-for-author"] },
    { number: 4, labels: ["has-open-pr"] },
    { number: 9, labels: ["changes-requested"] },
  ]);
  assert.deepEqual(f.seen.removed, [{ number: 2, name: "waiting-for-author" }]);
});

const FACTS = { kind: "issue", number: 10, labels: ["bug", "area: cli", "approved-for-pr"], issues: { 3: { pr: false }, 4: { pr: true }, 5: { pr: false } }, maintainer: false };
const answer = (o) => JSON.stringify({ labels: [], close: "none", duplicate_of: null, related: [], pr_matches_issue: null, pr_note: "", reason: "r", ...o });

test("plan keeps only labels that exist and that triage may set", () => {
  const p = plan(answer({ labels: ["bug", "nope", "approved-for-pr", "area: cli", "bug"] }), FACTS);
  assert.deepEqual(p.labels, ["bug", "area: cli"]);
});

test("plan closes a duplicate only of a real other issue", () => {
  assert.equal(plan(answer({ close: "duplicate", duplicate_of: 3 }), FACTS).close, "duplicate");
  assert.equal(plan(answer({ close: "duplicate", duplicate_of: 4 }), FACTS).close, "none");
  assert.equal(plan(answer({ close: "duplicate", duplicate_of: 10 }), FACTS).close, "none");
  assert.equal(plan(answer({ close: "duplicate", duplicate_of: 99 }), FACTS).close, "none");
  assert.equal(plan(answer({ close: "duplicate", duplicate_of: 3 }), { ...FACTS, kind: "pr" }).close, "none");
});

test("plan never closes an item of a maintainer and ignores unknown close values", () => {
  assert.equal(plan(answer({ close: "spam" }), { ...FACTS, maintainer: true }).close, "none");
  assert.equal(plan(answer({ close: "stale" }), FACTS).close, "none");
  assert.equal(plan(answer({ close: "spam" }), FACTS).close, "spam");
});

test("plan links a possible duplicate as related when it does not close", () => {
  assert.deepEqual(plan(answer({ duplicate_of: 3, related: [5, 4, 10, 5] }), FACTS).related, [3, 5]);
});

test("plan keeps a PR note only when the PR does not match, without mentions", () => {
  const pr = { ...FACTS, kind: "pr" };
  assert.equal(plan(answer({ pr_matches_issue: true, pr_note: "x" }), pr).note, "");
  assert.equal(plan(answer({ pr_matches_issue: false, pr_note: "ask @boss" }), pr).note, "ask @\u200bboss");
  assert.equal(plan(answer({ pr_matches_issue: false, pr_note: "issue note" }), FACTS).note, "");
});

test("plan refuses an answer that is not JSON", () => {
  assert.equal(plan("", FACTS), null);
  assert.equal(plan("not json", FACTS), null);
});

test("referencedNumbers reads only positive integers", () => {
  assert.deepEqual(referencedNumbers(answer({ duplicate_of: 3, related: [5, -1, "7", 5] })), [3, 5]);
  assert.deepEqual(referencedNumbers("x"), []);
});

test("every comment that closes ends with the Discord line", () => {
  assert.ok(commentFor({ close: "spam", related: [], note: "" }, "issue", "https://discord.gg/HcBKJHXmnu").endsWith(DISCORD));
  const dup = commentFor({ close: "duplicate", duplicateOf: 3, related: [], note: "" }, "issue", "https://discord.gg/HcBKJHXmnu");
  assert.match(dup, /Duplicate of #3/);
  assert.ok(dup.endsWith(DISCORD));
  assert.equal(commentFor({ close: "none", related: [], note: "" }, "issue", "u"), "");
  assert.equal(commentFor({ close: "none", related: [3], note: "n" }, "pr", "u"), "These issues look related: #3.\n\nTriage note: this PR may not match the issue it links. n");
});

test("the triage file has the item, the labels, other issues and the PR diff", () => {
  const text = buildContext({
    item: { number: 7, title: "T", body: "B", user: { login: "a" } },
    kind: "pr",
    labels: [{ name: "bug", description: "Broken" }],
    issues: [{ number: 3, state: "open", title: "Old", body: "x ".repeat(200) }],
    linked: [{ number: 3, title: "Old", body: "Fix it" }],
    files: [{ filename: "a.js", additions: 1, deletions: 0, patch: "+x" }],
  });
  assert.match(text, /^# Pull request #7/);
  assert.match(text, /- bug: Broken/);
  assert.match(text, /- #3 \[open\] Old :: x x/);
  assert.match(text, /## #3 Old/);
  assert.match(text, /```diff\n\+x\n```/);
});
