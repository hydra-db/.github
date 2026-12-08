const assert = require("node:assert/strict");
const test = require("node:test");
const gate = require("./pr-gate.cjs");
const { fake, withEnv } = require("./fake-github.cjs");

const { capPlan, closingRefs, composeComment, linkDecision } = gate;
const DISCORD = "If you think we closed this by mistake, tell us in #pr-discussion on Discord (https://discord.gg/HcBKJHXmnu).";
const BODY = "Closes #1\n\n## AI assistance\n\nNone.";
const APPROVED = [{ name: "approved-for-pr" }];

/** Run the gate on a fake PR event.
 * @param o (object): the PR fields and fake data to change from the defaults.
 * @return (Promise<object>): the record of writes.
 */
const run = async ({
  login = "newbie",
  type = "User",
  number = 7,
  body = BODY,
  labels = [],
  action = "opened",
  sender = login,
  draft = false,
  state = "open",
  createdAt = "2026-12-09T00:00:00Z",
  issues = { 1: { user: { login: "newbie" }, labels: APPROVED } },
  roster = [],
  trusted,
  perms = {},
  otherPrs = [{ number: 3 }],
  merged = [],
  open = null,
  comments = {},
  env = {},
  issueError,
} = {}) => {
  const pr = { number, body, labels, draft, state, created_at: createdAt, user: { login, type } };
  const f = fake({
    issueError,
    roster,
    trusted,
    perms,
    issues,
    comments,
    payload: { action, sender: { login: sender }, pull_request: pr },
    search: (q) => {
      if (q.includes("is:merged")) return merged;
      if (q.includes("is:open")) return open ?? [pr];
      return [{ number }, ...otherPrs];
    },
  });
  await withEnv({ GATE_START: "2026-12-08T00:00:00Z", ...env }, () => gate(f));
  return f.seen;
};

test("closingRefs reads closing keywords and drops repeats", () => {
  assert.deepEqual(closingRefs("Closes #12, fixes: #3 and resolved #12. See #9."), [12, 3]);
  assert.deepEqual(closingRefs("Closes#12 and Closes #"), []);
  assert.deepEqual(closingRefs(null), []);
});

test("linkDecision accepts the issue author or an assignee of an approved issue", () => {
  assert.equal(linkDecision("a", [{ number: 1, labels: APPROVED, user: { login: "a" } }]).ok, true);
  assert.equal(linkDecision("a", [{ number: 1, labels: APPROVED, user: { login: "b" }, assignees: [{ login: "a" }] }]).ok, true);
  assert.deepEqual(linkDecision("a", [{ number: 1, labels: APPROVED, user: { login: "b" } }]), { ok: false, notAssigned: 1 });
  assert.deepEqual(linkDecision("a", [{ number: 1, labels: [], user: { login: "a" } }]), { ok: false, notAssigned: null });
});

test("capPlan closes the newest PRs over the cap and never old or overridden ones", () => {
  const start = new Date("2026-12-08T00:00:00Z");
  const p = (number, extra = {}) => ({ number, created_at: "2026-12-09T00:00:00Z", labels: [], ...extra });
  assert.deepEqual(capPlan([p(5), p(6), p(7)], 2, start), [7]);
  assert.deepEqual(capPlan([p(5), p(6)], 2, start), []);
  assert.deepEqual(capPlan([p(5), p(6), p(7, { labels: [{ name: "gate-override" }] })], 2, start), [6]);
  assert.deepEqual(capPlan([p(5), p(6), p(7, { created_at: "2026-12-01T00:00:00Z" })], 2, start), [6]);
});

test("composeComment adds the Discord line only when it closes", () => {
  const open = composeComment({ welcome: "Hi", reasons: [], closing: false, discordUrl: "https://discord.gg/HcBKJHXmnu" });
  assert.equal(open, "Hi");
  const closed = composeComment({ welcome: "Hi", reasons: ["Why"], closing: true, discordUrl: "https://discord.gg/HcBKJHXmnu" });
  assert.match(closed, /^Hi\n\nWhy\n\n/);
  assert.ok(closed.endsWith(DISCORD));
});

test("a PR with no linked issue is closed with one comment that has the Discord line", async () => {
  const seen = await run({ body: "## AI assistance\n\nNone." });
  assert.deepEqual(seen.closed, [7]);
  assert.equal(seen.comments.length, 1);
  assert.match(seen.comments[0].body, /does not link an approved issue/);
  assert.ok(seen.comments[0].body.endsWith(DISCORD));
  assert.equal(seen.outputs.open, "false");
  assert.equal(seen.failed.length, 1);
});

test("a PR that links an approved issue of its author passes with no comment", async () => {
  const seen = await run();
  assert.deepEqual(seen.closed, []);
  assert.deepEqual(seen.comments, []);
  assert.deepEqual(seen.failed, []);
  assert.equal(seen.outputs.open, "true");
});

test("a PR that links an unapproved issue or a PR is closed", async () => {
  assert.deepEqual((await run({ issues: { 1: { user: { login: "newbie" } } } })).closed, [7]);
  assert.deepEqual((await run({ issues: { 1: { user: { login: "newbie" }, labels: APPROVED, pull_request: {} } } })).closed, [7]);
});

test("an approved issue of another author tells the PR author to /take it", async () => {
  const seen = await run({ issues: { 1: { user: { login: "other" }, labels: APPROVED } } });
  assert.deepEqual(seen.closed, [7]);
  assert.match(seen.comments[0].body, /Issue #1 is approved, but you are not its author or an assignee\. Comment `\/take`/);
});

test("a first PR that fails the gate gets one comment with the welcome and the gate reason", async () => {
  const seen = await run({ body: "## AI assistance\n\nNone.", otherPrs: [] });
  assert.equal(seen.comments.length, 1);
  const body = seen.comments[0].body;
  assert.match(body, /^<!-- hydra-db-pr-gate -->\nThank you for your first pull request in `sandbox`, @newbie!/);
  assert.match(body, /discord\.gg\/HcBKJHXmnu\)\. We run hackathons there/);
  assert.match(body, /does not link an approved issue/);
  assert.ok(body.endsWith(DISCORD));
  assert.deepEqual(seen.closed, [7]);
});

test("a first PR that passes gets only the welcome, with no Discord close line", async () => {
  const seen = await run({ otherPrs: [] });
  assert.equal(seen.comments.length, 1);
  assert.match(seen.comments[0].body, /^<!-- hydra-db-pr-gate -->\nThank you for your first pull request/);
  assert.ok(!seen.comments[0].body.includes("by mistake"));
  assert.deepEqual(seen.closed, []);
});

test("no welcome on later events of a first PR", async () => {
  const seen = await run({ otherPrs: [], action: "edited" });
  assert.deepEqual(seen.comments, []);
});

test("a third open PR of an author with no merged PR is closed by the cap", async () => {
  const open = [5, 6, 7].map((number) => ({ number, created_at: "2026-12-09T00:00:00Z", labels: [] }));
  const seen = await run({ open });
  assert.deepEqual(seen.closed, [7]);
  assert.equal(seen.comments.length, 1);
  assert.match(seen.comments[0].body, /You have 3 open PRs, and your limit is 2\./);
  assert.ok(seen.comments[0].body.endsWith(DISCORD));
});

test("the cap is 10 after the first merged PR", async () => {
  const open = [5, 6, 7].map((number) => ({ number, created_at: "2026-12-09T00:00:00Z", labels: [] }));
  const seen = await run({ open, merged: [{ number: 2 }] });
  assert.deepEqual(seen.closed, []);
  const eleven = Array.from({ length: 11 }, (_, i) => ({ number: 20 + i, created_at: "2026-12-09T00:00:00Z", labels: [] }));
  const over = await run({ open: eleven, number: 30, merged: [{ number: 2 }] });
  assert.deepEqual(over.closed, [30]);
});

test("the cap closes the newest PR, not an older PR that was reopened", async () => {
  const open = [5, 6, 7].map((number) => ({ number, created_at: "2026-12-09T00:00:00Z", labels: [] }));
  const seen = await run({ open, number: 5, action: "reopened" });
  assert.deepEqual(seen.closed, [7]);
  assert.deepEqual(seen.comments.map((c) => c.number), [7]);
});

test("the cap counts the new PR when search does not list it yet", async () => {
  const open = [5, 6].map((number) => ({ number, created_at: "2026-12-09T00:00:00Z", labels: [] }));
  const seen = await run({ open });
  assert.deepEqual(seen.closed, [7]);
});

test("draft PRs and edits are not capped", async () => {
  const open = [5, 6].map((number) => ({ number, created_at: "2026-12-09T00:00:00Z", labels: [] }));
  assert.deepEqual((await run({ open, draft: true })).closed, []);
  assert.deepEqual((await run({ open, action: "edited" })).closed, []);
});

test("a missing AI assistance section fails the check and does not close", async () => {
  const seen = await run({ body: "Closes #1" });
  assert.deepEqual(seen.closed, []);
  assert.equal(seen.comments.length, 1);
  assert.match(seen.comments[0].body, /AI assistance/);
  assert.ok(!seen.comments[0].body.includes("by mistake"));
  assert.equal(seen.failed.length, 1);
});

test("the same comment is not posted twice", async () => {
  const comments = { 7: [{ id: 1, user: { type: "Bot" }, body: `<!-- hydra-db-pr-gate -->\n${gate.AI_REASON}` }] };
  const seen = await run({ body: "Closes #1", comments });
  assert.deepEqual(seen.comments, []);
  assert.equal(seen.failed.length, 1);
});

for (const [name, options, labelled] of [
  ["roster maintainers", { roster: ["newbie"] }, []],
  ["write access", { perms: { newbie: "write" } }, []],
  ["admin access", { perms: { newbie: "admin" } }, []],
  ["bots", { type: "Bot" }, []],
  ["the override label", { labels: [{ name: "gate-override" }] }, []],
  ["PRs opened before the gate start", { createdAt: "2026-12-01T00:00:00Z" }, []],
  ["closed PRs", { state: "closed" }, []],
  ["a reopen by a maintainer", { action: "reopened", sender: "boss", perms: { boss: "write" } }, ["gate-override"]],
]) {
  test(`the gate exempts ${name}`, async () => {
    const seen = await run({ ...options, body: "## AI assistance\n\nNone.", otherPrs: [] });
    assert.deepEqual(seen.closed, []);
    assert.deepEqual(seen.comments, []);
    assert.deepEqual(seen.labels.flatMap((l) => l.labels), labelled);
  });
}

test("a reopen by the author is gated again", async () => {
  const seen = await run({ action: "reopened", body: "## AI assistance\n\nNone." });
  assert.deepEqual(seen.closed, [7]);
});

test("maintainer-permission admin does not count write access", async () => {
  const seen = await run({ perms: { newbie: "write" }, body: "## AI assistance\n\nNone.", env: { MAINTAINER_PERMISSION: "admin" } });
  assert.deepEqual(seen.closed, [7]);
});

test("a missing vouched.json leaves only repository permission", async () => {
  assert.deepEqual((await run({ roster: null, body: "## AI assistance\n\nNone." })).closed, [7]);
  assert.deepEqual((await run({ roster: null, perms: { newbie: "write" }, body: "## AI assistance\n\nNone." })).closed, []);
});

test("a failed issue lookup that is not 404 stops the gate and closes nothing", async () => {
  await assert.rejects(run({ issueError: 502 }), /502/);
});

test("an edit of a first PR updates the one gate comment and keeps the welcome", async () => {
  const comments = {};
  const first = await run({ otherPrs: [], body: "Closes #1", comments });
  assert.equal(first.comments.length, 1);
  const edit = await run({ otherPrs: [], body: "Closes #1", action: "edited", comments, env: {} });
  assert.deepEqual(edit.comments, []);
  assert.deepEqual(edit.edited, []);
  const fixed = await run({ otherPrs: [], action: "edited", comments });
  assert.deepEqual(fixed.comments, []);
  assert.equal(fixed.edited.length, 1);
  assert.match(fixed.edited[0].body, /^<!-- hydra-db-pr-gate -->\nThank you for your first pull request[^]*\n\nThe PR now meets the contribution rules\.$/);
});

const OPEN3 = [5, 6, 7].map((number) => ({ number, created_at: "2026-12-09T00:00:00Z", labels: [] }));

test("a trusted author gets the cap of 10 with no merged PR, and the trusted-contributor label", async () => {
  const seen = await run({ open: OPEN3, trusted: ["Newbie"] });
  assert.deepEqual(seen.closed, []);
  assert.deepEqual(seen.labels, [{ number: 7, labels: ["trusted-contributor"] }]);
  const plain = await run({ open: OPEN3, trusted: [] });
  assert.deepEqual(plain.closed, [7]);
});

test("a trusted author still needs a linked approved issue", async () => {
  const seen = await run({ body: "## AI assistance\n\nNone.", trusted: ["newbie"] });
  assert.deepEqual(seen.closed, [7]);
});

test("a reopen by a trusted person is not an override", async () => {
  const seen = await run({ action: "reopened", sender: "helper", trusted: ["helper"], body: "## AI assistance\n\nNone." });
  assert.deepEqual(seen.closed, [7]);
  assert.ok(!seen.labels.flatMap((l) => l.labels).includes("gate-override"));
});

test("a vouched.json with no trusted list gives no trusted people", async () => {
  const seen = await run({ open: OPEN3 });
  assert.deepEqual(seen.closed, [7]);
  assert.deepEqual(seen.labels, []);
});
