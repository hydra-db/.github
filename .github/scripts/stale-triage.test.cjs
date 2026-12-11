const assert = require("node:assert/strict");
const test = require("node:test");
const staleLabels = require("./stale-labels.cjs");
const { buildContext } = require("./triage-collect.cjs");
const { allowedLabels, commentFor, plan, referencedNumbers } = require("./triage-apply.cjs");
const { fake } = require("./fake-github.cjs");

const { hasOpenPr, labelChanges, lastHumanCommenter, waitsForPush } = staleLabels;
const prLabels = staleLabels.prStatus;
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

test("waiting-on-author is set only while the reviewed commit is still the PR head", () => {
  const pr = (state, oid, head) => ({ headRefOid: head, latestOpinionatedReviews: { nodes: state ? [{ state, commit: { oid } }] : [] } });
  assert.equal(waitsForPush(pr("CHANGES_REQUESTED", "a", "a")), true);
  assert.equal(waitsForPush(pr("CHANGES_REQUESTED", "a", "b")), false);
  assert.equal(waitsForPush(pr("APPROVED", "a", "a")), false);
  assert.equal(waitsForPush(pr(null, "a", "a")), false);
});

test("a maintainer's PR is never marked for the stale jobs to close", () => {
  const pr = { isDraft: false, mergeable: "CONFLICTING", headRefOid: "a", latestOpinionatedReviews: { nodes: [{ state: "CHANGES_REQUESTED", commit: { oid: "a" } }] } };
  assert.deepEqual(prLabels(pr), { "waiting-on-author": true, "waiting-on-review": false, "needs-rebase": true });
  assert.deepEqual(prLabels(pr, true), { "waiting-on-author": false, "waiting-on-review": false, "needs-rebase": false });
});

test("labelChanges adds and removes only what differs", () => {
  assert.deepEqual(labelChanges([{ name: "a" }], { a: true, b: true, c: false }), { add: ["b"], remove: [] });
  assert.deepEqual(labelChanges([{ name: "a" }, { name: "c" }], { a: false, c: true }), { add: [], remove: ["a"] });
});

test("the label pass marks issues that wait for the author and PRs that wait for a push", async () => {
  const issues = [
    issue({ number: 1, comments: [["reporter"], ["boss"]] }),
    issue({ number: 2, comments: [["boss"], ["reporter"]], labels: ["waiting-on-author"] }),
    issue({ number: 3, author: "boss", comments: [["boss"]] }),
    issue({ number: 4, labels: ["approved-for-pr"], assignees: ["dev"], prs: [{ state: "OPEN", author: { login: "dev" } }] }),
    issue({ number: 5, labels: ["approved-for-pr"], comments: [["reporter"], ["boss"]] }),
    // Exempt from stale: never marked, and a mark from an older run is taken away.
    issue({ number: 6, labels: ["pinned"], comments: [["reporter"], ["boss"]] }),
    issue({ number: 7, labels: ["needs-design", "waiting-on-author"], comments: [["reporter"], ["boss"]] }),
  ];
  const prs = [
    {
      number: 9,
      isDraft: false,
      mergeable: "MERGEABLE",
      labels: { nodes: [{ name: "waiting-on-review" }] },
      headRefOid: "abc",
      latestOpinionatedReviews: { nodes: [{ state: "CHANGES_REQUESTED", commit: { oid: "abc" } }] },
    },
    {
      number: 11,
      isDraft: false,
      mergeable: "CONFLICTING",
      labels: { nodes: [{ name: "waiting-on-author" }] },
      headRefOid: "new",
      latestOpinionatedReviews: { nodes: [{ state: "CHANGES_REQUESTED", commit: { oid: "old" } }] },
    },
    {
      number: 13,
      author: { login: "boss" },
      isDraft: false,
      mergeable: "CONFLICTING",
      labels: { nodes: [{ name: "waiting-on-author" }] },
      headRefOid: "m",
      latestOpinionatedReviews: { nodes: [{ state: "CHANGES_REQUESTED", commit: { oid: "m" } }] },
    },
    {
      number: 12,
      isDraft: true,
      mergeable: "UNKNOWN",
      labels: { nodes: [{ name: "needs-rebase" }] },
      headRefOid: "x",
      latestOpinionatedReviews: { nodes: [] },
    },
  ];
  const page = (nodes) => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });
  const f = fake({
    perms: { boss: "write" },
    graphql: async (q) => ({ repository: q.includes("pullRequests") ? { pullRequests: page(prs) } : { issues: page(issues) } }),
  });
  await staleLabels(f);
  assert.deepEqual(f.seen.labels, [
    { number: 1, labels: ["waiting-on-author"] },
    { number: 4, labels: ["has-open-pr"] },
    { number: 9, labels: ["waiting-on-author"] },
    { number: 11, labels: ["waiting-on-review", "needs-rebase"] },
  ]);
  assert.deepEqual(f.seen.removed, [
    { number: 2, name: "waiting-on-author" },
    { number: 7, name: "waiting-on-author" },
    { number: 9, name: "waiting-on-review" },
    { number: 11, name: "waiting-on-author" },
    { number: 13, name: "waiting-on-author" },
  ]);
  assert.deepEqual(f.seen.comments, [
    { number: 11, body: "This PR has merge conflicts with the base branch. Rebase it or merge the base branch into it, then push." },
  ]);
});

const FACTS = { kind: "issue", number: 10, labels: ["bug", "area: cli", "approved-for-pr"], issues: { 3: { pr: false, open: true }, 4: { pr: true, open: true }, 5: { pr: false, open: true }, 6: { pr: false, open: false }, 12: { pr: false, open: true } }, maintainer: false };
const answer = (o) => JSON.stringify({ labels: [], close: "none", duplicate_of: null, related: [], pr_matches_issue: null, pr_note: "", reason: "r", ...o });

test("plan keeps only labels that exist and that triage may set", () => {
  const p = plan(answer({ labels: ["bug", "nope", "approved-for-pr", "area: cli", "bug"] }), FACTS);
  assert.deepEqual(p.labels, ["bug", "area: cli"]);
});

test("plan never adds the gate labels that repositories read to skip their checks", () => {
  const facts = { ...FACTS, kind: "pr", labels: ["bug", "tests-ok", "size-ok", "gate-override", "approved-for-pr"] };
  assert.deepEqual(plan(answer({ labels: ["tests-ok", "size-ok", "gate-override", "approved-for-pr", "bug"] }), facts).labels, ["bug"]);
});

test("plan adds only the caller's allowed labels when the caller sets them", () => {
  const facts = { ...FACTS, labels: ["bug", "area: cli", "question"], allowed: allowedLabels("bug,\n area: cli \n") };
  assert.deepEqual(facts.allowed, ["bug", "area: cli"]);
  assert.deepEqual(plan(answer({ labels: ["question", "area: cli", "bug"] }), facts).labels, ["area: cli", "bug"]);
  assert.equal(allowedLabels(""), null);
  assert.equal(allowedLabels(undefined), null);
});

test("plan closes a duplicate only of a real other issue", () => {
  assert.equal(plan(answer({ close: "duplicate", duplicate_of: 3 }), FACTS).close, "duplicate");
  assert.equal(plan(answer({ close: "duplicate", duplicate_of: 4 }), FACTS).close, "none");
  assert.equal(plan(answer({ close: "duplicate", duplicate_of: 10 }), FACTS).close, "none");
  assert.equal(plan(answer({ close: "duplicate", duplicate_of: 99 }), FACTS).close, "none");
  assert.equal(plan(answer({ close: "duplicate", duplicate_of: 3 }), { ...FACTS, kind: "pr" }).close, "none");
});

test("plan closes a duplicate only of an older open issue, and links the others as related", () => {
  // #6 is closed: it may itself be a duplicate of this issue. #12 is newer than this issue (#10).
  for (const n of [6, 12]) {
    const p = plan(answer({ close: "duplicate", duplicate_of: n }), FACTS);
    assert.equal(p.close, "none");
    assert.deepEqual(p.related, [n]);
  }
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

const claims = require("./claims.cjs");
const triageApply = require("./triage-apply.cjs");
const { slackMessage } = triageApply;
const { withEnv } = require("./fake-github.cjs");

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-20T00:00:00Z");
/** Make an approved issue node as the claims query returns it.
 * @param o (object): `assignees`, `events` ([login, iso time]) and `prs` (PR states).
 * @return (object): the node.
 */
const claimIssue = ({ number = 1, assignees = ["dev"], events = [["dev", "2026-12-10T00:00:00Z"]], prs = [] } = {}) => ({
  number,
  assignees: { nodes: assignees.map((login) => ({ login })) },
  closedByPullRequestsReferences: { nodes: prs.map((state) => ({ state })) },
  timelineItems: { nodes: events.map(([login, createdAt]) => ({ createdAt, assignee: { login } })) },
});

test("a claim expires 7 days after the last assignment when no open PR links the issue", () => {
  assert.deepEqual(claims.expiredClaims(claimIssue(), NOW, 7).map((c) => c.login), ["dev"]);
  assert.deepEqual(claims.expiredClaims(claimIssue({ prs: ["OPEN"] }), NOW, 7), []);
  assert.deepEqual(claims.expiredClaims(claimIssue({ prs: ["CLOSED"] }), NOW, 7).length, 1);
  assert.deepEqual(claims.expiredClaims(claimIssue({ events: [["dev", "2026-12-01T00:00:00Z"], ["dev", "2026-12-15T00:00:00Z"]] }), NOW, 7), []);
  assert.deepEqual(claims.expiredClaims(claimIssue({ events: [] }), NOW, 7), []);
  assert.deepEqual(claims.expiredClaims(claimIssue({ events: [["dev", new Date(NOW - 7 * DAY + 1).toISOString()]] }), NOW, 7), []);
});

test("the claims pass unassigns non-maintainers with one comment, and keeps maintainers", async () => {
  const issues = [claimIssue({ number: 1, events: [["dev", "2026-11-01T00:00:00Z"]] }), claimIssue({ number: 2, assignees: ["boss"], events: [["boss", "2026-11-01T00:00:00Z"]] })];
  const f = fake({
    perms: { boss: "write" },
    graphql: async () => ({ repository: { issues: { nodes: issues, pageInfo: { hasNextPage: false } } } }),
  });
  await withEnv({ CLAIM_DAYS: "7" }, () => claims(f));
  assert.deepEqual(f.seen.unassigned, [{ number: 1, assignees: ["dev"] }]);
  assert.equal(f.seen.comments.length, 1);
  assert.match(f.seen.comments[0].body, /^@dev, we removed your assignment\. No open PR links this issue 7 days after you took it\. The issue is free to `\/take` again\./);
});

test("plan sets hot path only when the caller turns it on and the item is not closed", () => {
  const on = { ...FACTS, hotPathEnabled: true };
  const hot = plan(answer({ hot_path: true, hot_path_summary: "a\nb\n\nc\nd" }), on);
  assert.equal(hot.hotPath, true);
  assert.equal(hot.summary, "a\nb\nc");
  assert.equal(plan(answer({ hot_path: true }), FACTS).hotPath, false);
  assert.equal(plan(answer({ hot_path: true, close: "spam" }), on).hotPath, false);
  assert.deepEqual(plan(answer({ labels: ["hot-path", "later", "bug"] }), { ...on, labels: [...FACTS.labels, "hot-path", "later"] }).labels, ["bug"]);
});

test("the Slack message escapes item text and tags the configured people", () => {
  const m = slackMessage({
    repo: "hydra-db/hydradb",
    kind: "issue",
    number: 5,
    url: "https://github.com/hydra-db/hydradb/issues/5",
    title: "Slow <!channel> & scan",
    hotPath: true,
    summary: "Scans are slow.\n<@U999> is on the hot path.",
    mentions: ["U0AQKN83T5K", "U0AGD80CPMK"],
  });
  assert.equal(
    m.text,
    "Hot path issue in hydra-db/hydradb: <https://github.com/hydra-db/hydradb/issues/5|#5 Slow &lt;!channel&gt; &amp; scan>\n" +
      "Scans are slow.\n&lt;@U999&gt; is on the hot path.\n<@U0AQKN83T5K> <@U0AGD80CPMK> please take a look.",
  );
});

/** Run triage apply on issue #10 with a mocked Slack webhook.
 * @param o (object): `env` values, `labels` already on the item, and `status` of the webhook answer.
 * @return (Promise<object>): the record of writes plus `posts`, the webhook calls.
 */
const applyHot = async ({ env = {}, labels = [], status = 200, comments = {} } = {}) => {
  const f = fake({
    comments,
    labels: [{ name: "bug" }],
    issues: { 10: { title: "Slow scan", html_url: "https://github.com/hydra-db/hydradb/issues/10", user: { login: "newbie" }, labels } },
    payload: { issue: { number: 10 } },
  });
  const posts = [];
  const saved = global.fetch;
  global.fetch = async (url, init) => {
    posts.push({ url, body: JSON.parse(init.body) });
    return { ok: status < 300, status };
  };
  try {
    await withEnv(
      {
        TRIAGE_RESULT: answer({ labels: ["bug"], hot_path: true, hot_path_summary: "Scans are slow." }),
        HOT_PATH_AREAS: "storage",
        SLACK_MENTIONS: "U0AQKN83T5K U0AGD80CPMK U0BLVS03JCW",
        SLACK_OSS_WEBHOOK_URL: "https://hooks.example.test/secret-path",
        ...env,
      },
      () => triageApply(f),
    );
  } finally {
    global.fetch = saved;
  }
  return { ...f.seen, posts };
};

test("a hot path item gets the label and exactly one Slack message", async () => {
  const seen = await applyHot();
  assert.deepEqual(seen.labels, [{ number: 10, labels: ["bug"] }, { number: 10, labels: ["hot-path"] }]);
  assert.equal(seen.posts.length, 1);
  assert.equal(seen.posts[0].url, "https://hooks.example.test/secret-path");
  assert.match(seen.posts[0].body.text, /<@U0AQKN83T5K> <@U0AGD80CPMK> <@U0BLVS03JCW> please take a look\.$/);
  assert.ok(!seen.logs.join("\n").includes("secret-path"));
});

test("no second Slack message after a delivered one", async () => {
  const comments = {};
  const first = await applyHot({ comments });
  assert.equal(first.posts.length, 1);
  assert.match(first.comments[0].body, /<!-- hydra-db-slack-sent: hot-path -->/);
  const again = await applyHot({ labels: [{ name: "hot-path" }], comments });
  assert.equal(again.posts.length, 0);
  assert.deepEqual(again.labels, [{ number: 10, labels: ["bug"] }]);
  assert.deepEqual(again.comments, []);
});

test("a failed Slack post keeps the label and a rerun sends it once", async () => {
  const comments = {};
  const failed = await applyHot({ comments, status: 500 });
  assert.equal(failed.posts.length, 1);
  assert.deepEqual(failed.labels.at(-1), { number: 10, labels: ["hot-path"] });
  assert.deepEqual(failed.comments, []);
  const rerun = await applyHot({ labels: [{ name: "hot-path" }], comments });
  assert.equal(rerun.posts.length, 1);
  const third = await applyHot({ labels: [{ name: "hot-path" }], comments });
  assert.equal(third.posts.length, 0);
});

test("an item that already has the security label is never closed by triage", async () => {
  const seen = await applyHot({ labels: [{ name: "security" }], env: { HOT_PATH_AREAS: "", TRIAGE_RESULT: answer({ security: false, close: "spam" }) } });
  assert.deepEqual(seen.closed, []);
  assert.match(seen.comments[0].body, /security problem/);
});

test("hot path is off when the caller does not set hot-path-areas", async () => {
  const seen = await applyHot({ env: { HOT_PATH_AREAS: "" } });
  assert.equal(seen.posts.length, 0);
  assert.deepEqual(seen.labels, [{ number: 10, labels: ["bug"] }]);
});

test("a missing webhook secret skips Slack and still adds the label", async () => {
  const seen = await applyHot({ env: { SLACK_OSS_WEBHOOK_URL: "" } });
  assert.equal(seen.posts.length, 0);
  assert.deepEqual(seen.labels.at(-1), { number: 10, labels: ["hot-path"] });
  assert.ok(seen.logs.includes("SLACK_OSS_WEBHOOK_URL is not set. Slack message skipped."));
});

test("a Slack error is logged without the webhook URL", async () => {
  const seen = await applyHot({ status: 500 });
  assert.ok(seen.logs.includes("Slack webhook answered HTTP 500."));
  assert.ok(!seen.logs.join("\n").includes("secret-path"));
});

test("plan marks security, never closes it, and drops the free text note", () => {
  const pr = { ...FACTS, kind: "pr" };
  const p = plan(answer({ security: true, security_summary: "Token in logs.\nSecond.\nThird.", close: "spam", pr_matches_issue: false, pr_note: "x" }), pr);
  assert.equal(p.security, true);
  assert.equal(p.close, "none");
  assert.equal(p.note, "");
  assert.equal(p.securitySummary, "Token in logs.\nSecond.");
  assert.equal(plan(answer({ security: true, close: "duplicate", duplicate_of: 3 }), FACTS).close, "none");
  assert.deepEqual(plan(answer({ labels: ["security", "bug"] }), { ...FACTS, labels: [...FACTS.labels, "security"] }).labels, ["bug"]);
});

test("the security comment points to private reporting and has no model text", () => {
  const body = commentFor({ close: "none", related: [], note: "", security: true }, "issue", "u");
  assert.match(body, /^This issue may be about a security problem\. Do not post more details about it here\./);
  assert.match(body, /\*\*Report a vulnerability\*\* on the \*\*Security\*\* tab/);
  assert.match(body, /SECURITY\.md/);
});

test("the security Slack message starts with <!channel> and tags people only for hot path", () => {
  const base = { repo: "hydra-db/x", kind: "issue", number: 5, url: "https://u/5", title: "Leak", securitySummary: "Token in logs.", summary: "Write path.", mentions: ["U0AQKN83T5K"] };
  assert.equal(
    slackMessage({ ...base, security: true, hotPath: false }).text,
    "<!channel> Security issue in hydra-db/x: <https://u/5|#5 Leak>\nToken in logs.\nPlease take a look.",
  );
  assert.equal(
    slackMessage({ ...base, security: true, hotPath: true }).text,
    "<!channel> Security and hot path issue in hydra-db/x: <https://u/5|#5 Leak>\nToken in logs.\nWrite path.\n<@U0AQKN83T5K> please take a look.",
  );
});

test("a security item in any repository gets the label, the note and one <!channel> message, and stays open", async () => {
  const seen = await applyHot({
    env: { HOT_PATH_AREAS: "", TRIAGE_RESULT: answer({ security: true, security_summary: "Token in logs.", close: "spam" }) },
  });
  assert.deepEqual(seen.labels, [{ number: 10, labels: ["security"] }]);
  assert.equal(seen.posts.length, 1);
  assert.match(seen.posts[0].body.text, /^<!channel> Security issue in hydra-db\/sandbox: /);
  assert.ok(!seen.posts[0].body.text.includes("<@U"));
  assert.deepEqual(seen.closed, []);
  assert.equal(seen.comments.length, 1);
  assert.match(seen.comments[0].body, /security problem/);
});

test("security and hot path together send one message with <!channel> and the tags", async () => {
  const seen = await applyHot({
    env: { TRIAGE_RESULT: answer({ security: true, security_summary: "Auth bypass.", hot_path: true, hot_path_summary: "Query path." }) },
  });
  assert.deepEqual(seen.labels, [{ number: 10, labels: ["security", "hot-path"] }]);
  assert.equal(seen.posts.length, 1);
  assert.match(seen.posts[0].body.text, /^<!channel> Security and hot path issue/);
  assert.match(seen.posts[0].body.text, /<@U0AQKN83T5K> <@U0AGD80CPMK> <@U0BLVS03JCW> please take a look\.$/);
});

test("no second security message after a delivered one", async () => {
  const comments = { 10: [{ id: 1, user: { type: "Bot" }, body: "x\n\n<!-- hydra-db-slack-sent: security -->" }] };
  const seen = await applyHot({
    labels: [{ name: "security" }],
    comments,
    env: { HOT_PATH_AREAS: "", TRIAGE_RESULT: answer({ security: true, security_summary: "Token in logs." }) },
  });
  assert.equal(seen.posts.length, 0);
});

test("plan closes a clear usage question on an issue only", () => {
  assert.equal(plan(answer({ close: "question" }), FACTS).close, "question");
  assert.equal(plan(answer({ close: "question" }), { ...FACTS, kind: "pr" }).close, "none");
  assert.equal(plan(answer({ close: "question" }), { ...FACTS, maintainer: true }).close, "none");
  assert.equal(plan(answer({ close: "question", security: true }), FACTS).close, "none");
});

test("the question reply points to Discord and ends with the Discord line", () => {
  const body = commentFor({ close: "question", related: [], note: "" }, "issue", "https://discord.gg/HcBKJHXmnu");
  assert.match(body, /^Thank you for the question\. Please ask questions in our Discord server \(https:\/\/discord\.gg\/HcBKJHXmnu\)\. Issues are for bug reports and feature requests/);
  assert.ok(body.endsWith(DISCORD));
});

const prStatus = require("./pr-status.cjs");
test("a push or a review request sets waiting-on-review and removes waiting-on-author", async () => {
  const f = fake({ payload: { action: "synchronize", pull_request: { number: 9 } } });
  f.github.rest.pulls.get = async () => ({ data: { state: "open", draft: false, labels: [{ name: "waiting-on-author" }] } });
  await prStatus(f);
  assert.deepEqual(f.seen.labels, [{ number: 9, labels: ["waiting-on-review"] }]);
  assert.deepEqual(f.seen.removed, [{ number: 9, name: "waiting-on-author" }]);
  const draft = fake({ payload: { action: "opened", pull_request: { number: 9 } } });
  draft.github.rest.pulls.get = async () => ({ data: { state: "open", draft: true, labels: [] } });
  await prStatus(draft);
  assert.deepEqual(draft.seen.labels, []);
});

test("triage never closes a trusted author's item as spam, but still closes a duplicate", () => {
  const t = { ...FACTS, trusted: true };
  assert.equal(plan(answer({ close: "spam" }), t).close, "none");
  assert.equal(plan(answer({ close: "duplicate", duplicate_of: 3 }), t).close, "duplicate");
  assert.deepEqual(plan(answer({ labels: ["trusted-contributor", "bug"] }), { ...t, labels: [...FACTS.labels, "trusted-contributor"] }).labels, ["bug"]);
});

test("triage apply reads trusted from vouched.json and does not close as spam", async () => {
  const f = fake({
    trusted: ["newbie"],
    labels: [{ name: "bug" }],
    issues: { 10: { title: "X", html_url: "u", user: { login: "newbie" }, labels: [] } },
    payload: { issue: { number: 10 } },
  });
  await withEnv({ TRIAGE_RESULT: answer({ close: "spam" }), HOT_PATH_AREAS: "", SLACK_OSS_WEBHOOK_URL: "" }, () => triageApply(f));
  assert.deepEqual(f.seen.closed, []);
});
