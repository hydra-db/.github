const assert = require("node:assert/strict");
const test = require("node:test");
const welcome = require("./issue-welcome.cjs");
const { approve, take } = require("./issue-commands.cjs");
const { fake } = require("./fake-github.cjs");

const APPROVED = [{ name: "approved-for-pr" }];

/** Run the issue welcome on a fake issues opened event.
 * @param o (object): the author, other issues of the author, and permissions.
 * @return (Promise<object>): the record of writes.
 */
const opened = async ({ login = "newbie", type = "User", others = [], perms = {}, trusted } = {}) => {
  const f = fake({
    perms,
    trusted,
    payload: { action: "opened", issue: { number: 4, user: { login, type } } },
    search: () => [{ number: 4 }, ...others],
  });
  await welcome(f);
  return f.seen;
};

test("the first issue of an author gets one welcome with the Discord link", async () => {
  const seen = await opened();
  assert.equal(seen.comments.length, 1);
  assert.match(seen.comments[0].body, /^Thank you for your first issue in `sandbox`, @newbie! Join us on Discord \(https:\/\/discord\.gg\/HcBKJHXmnu\)/);
});

test("no welcome for a second issue, a bot or a maintainer", async () => {
  assert.deepEqual((await opened({ others: [{ number: 2 }] })).comments, []);
  assert.deepEqual((await opened({ type: "Bot" })).comments, []);
  assert.deepEqual((await opened({ perms: { newbie: "write" } })).comments, []);
});

/** Run an issue command on a fake issue_comment event.
 * @param o (object): the command handler, the comment, the commenter, the issue and fake data; `search` answers the merged-PR search.
 * @return (Promise<object>): the record of writes.
 */
const command = async ({ handler, body, who = "helper", issue = {}, perms = {}, others = {}, labels = [], search, trusted }) => {
  const full = { number: 4, state: "open", user: { login: "reporter" }, labels: APPROVED, assignees: [], ...issue };
  const f = fake({
    perms,
    labels,
    search,
    trusted,
    issues: { 4: full, ...others },
    payload: { action: "created", issue: full, comment: { id: 1, body, user: { login: who } } },
  });
  await handler(f);
  return f.seen;
};

test("/approved by a maintainer adds the label and creates it when missing", async () => {
  const seen = await command({ handler: approve, body: "/approved", who: "boss", perms: { boss: "admin" }, issue: { labels: [] } });
  assert.deepEqual(seen.created, ["approved-for-pr"]);
  assert.deepEqual(seen.labels, [{ number: 4, labels: ["approved-for-pr"] }]);
  assert.deepEqual(seen.reactions, ["+1"]);
  assert.match(seen.comments[0].body, /^Approved by @boss\. @reporter or an assignee .*`Closes #4`\. Anyone else can comment `\/take`/);
});

test("/approved by someone else is refused", async () => {
  const seen = await command({ handler: approve, body: "/approved", perms: { helper: "read" } });
  assert.deepEqual(seen.labels, []);
  assert.deepEqual(seen.reactions, ["-1"]);
  assert.match(seen.comments[0].body, /only maintainers can/);
});

test("/approvedx and text before the command are not commands", async () => {
  const seen = await command({ handler: approve, body: "/approvedx", who: "boss", perms: { boss: "admin" } });
  assert.deepEqual(seen.labels, []);
  assert.deepEqual(seen.comments, []);
});

test("/take assigns the commenter to an approved issue with no assignee", async () => {
  const seen = await command({ handler: take, body: "/take" });
  assert.deepEqual(seen.assigned, [{ number: 4, assignees: ["helper"] }]);
  assert.match(seen.comments[0].body, /^Assigned to @helper\. Open a PR with `Closes #4`/);
});

test("/take is refused on an unapproved, assigned or closed issue", async () => {
  assert.match((await command({ handler: take, body: "/take", issue: { labels: [] } })).comments[0].body, /not approved yet/);
  assert.match(
    (await command({ handler: take, body: "/take", issue: { assignees: [{ login: "x" }] } })).comments[0].body,
    /already assigned to @x/,
  );
  assert.match((await command({ handler: take, body: "/take", issue: { state: "closed" } })).comments[0].body, /is closed/);
});

test("/take allows 2 assigned issues before the first merged PR and 10 after", async () => {
  const held = (n) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [10 + i, { state: "open", assignees: [{ login: "helper" }] }]));
  const newbie = await command({ handler: take, body: "/take", others: held(2) });
  assert.deepEqual(newbie.assigned, []);
  assert.match(newbie.comments[0].body, /already have 2 open assigned issues, and your limit is 2: #10, #11\. The limit is 2 until your first PR is merged/);
  const merged = await command({ handler: take, body: "/take", others: held(2), search: () => [{ number: 1 }] });
  assert.deepEqual(merged.assigned, [{ number: 4, assignees: ["helper"] }]);
  const full = await command({ handler: take, body: "/take", others: held(10), search: () => [{ number: 1 }] });
  assert.match(full.comments[0].body, /and your limit is 10/);
});

test("/take tells the claim expiry", async () => {
  const seen = await command({ handler: take, body: "/take" });
  assert.match(seen.comments[0].body, /within 7 days, or the assignment is removed and the issue is free to `\/take` again\./);
});

test("/approved removes later and needs-design", async () => {
  const seen = await command({
    handler: approve,
    body: "/approved",
    who: "boss",
    perms: { boss: "admin" },
    issue: { labels: [{ name: "later" }, { name: "needs-design" }] },
    labels: [{ name: "approved-for-pr" }],
  });
  assert.deepEqual(seen.removed, [{ number: 4, name: "later" }, { number: 4, name: "needs-design" }]);
});

test("/take reads the live issue, not the event snapshot", async () => {
  const f = fake({
    issues: { 4: { state: "open", labels: APPROVED, assignees: [{ login: "rival" }] } },
    payload: { issue: { number: 4, state: "open", labels: APPROVED, assignees: [] }, comment: { id: 1, body: "/take", user: { login: "helper" } } },
  });
  await take(f);
  assert.deepEqual(f.seen.assigned, []);
  assert.match(f.seen.comments[0].body, /already assigned to @rival/);
});

test("when two people /take one issue at once, the later one is removed", async () => {
  const f = fake({
    issues: { 4: { state: "open", labels: APPROVED, assignees: [] } },
    comments: { 4: [{ id: 1, user: { login: "rival" }, body: "/take" }, { id: 2, user: { login: "helper" }, body: "/take" }] },
    payload: { issue: { number: 4, state: "open", labels: APPROVED, assignees: [] }, comment: { id: 2, body: "/take", user: { login: "helper" } } },
  });
  const add = f.github.rest.issues.addAssignees;
  f.github.rest.issues.addAssignees = async (args) => {
    f.issues[4].assignees = [{ login: "rival" }];
    return add(args);
  };
  await take(f);
  assert.deepEqual(f.seen.unassigned, [{ number: 4, assignees: ["helper"] }]);
  assert.match(f.seen.comments.at(-1).body, /@helper @rival took this issue first\./);
});

test("when one person takes two issues at once over the limit, the later assignment is removed", async () => {
  const f = fake({
    issues: {
      4: { state: "open", labels: APPROVED, assignees: [] },
      5: { state: "open", labels: APPROVED, assignees: [{ login: "helper" }] },
      6: { state: "open", labels: APPROVED, assignees: [] },
    },
    payload: { issue: { number: 4, state: "open", labels: APPROVED, assignees: [] }, comment: { id: 2, body: "/take", user: { login: "helper" } } },
  });
  const add = f.github.rest.issues.addAssignees;
  f.github.rest.issues.addAssignees = async (args) => {
    f.issues[6].assignees = [{ login: "helper" }];
    return add(args);
  };
  const at = { 5: "2026-12-01T00:00:00Z", 6: "2026-12-08T10:00:00Z", 4: "2026-12-08T10:00:01Z" };
  f.github.rest.issues.listEvents = async ({ issue_number }) => ({
    data: [{ event: "assigned", assignee: { login: "helper" }, created_at: at[issue_number] }],
  });
  await take(f);
  assert.deepEqual(f.seen.unassigned, [{ number: 4, assignees: ["helper"] }]);
  assert.match(f.seen.comments.at(-1).body, /you already have 2 open assigned issues, and your limit is 2: #5, #6/);
});

test("a run removes every assignment over the limit, also one that an earlier run kept", async () => {
  const f = fake({
    issues: {
      10: { state: "open", labels: APPROVED, assignees: [] },
      20: { state: "open", labels: APPROVED, assignees: [] },
      5: { state: "open", labels: APPROVED, assignees: [{ login: "helper" }] },
    },
    payload: { issue: { number: 10, state: "open", labels: APPROVED, assignees: [] }, comment: { id: 2, body: "/take", user: { login: "helper" } } },
  });
  const add = f.github.rest.issues.addAssignees;
  f.github.rest.issues.addAssignees = async (args) => {
    f.issues[20].assignees = [{ login: "helper" }];
    return add(args);
  };
  const removeAssignees = f.github.rest.issues.removeAssignees;
  f.github.rest.issues.removeAssignees = async (args) => {
    f.issues[args.issue_number].assignees = f.issues[args.issue_number].assignees.filter((a) => !args.assignees.includes(a.login));
    return removeAssignees(args);
  };
  const at = { 5: "2026-12-01T00:00:00Z", 10: "2026-12-08T10:00:00Z", 20: "2026-12-08T10:00:00Z" };
  f.github.rest.issues.listEvents = async ({ issue_number }) => ({
    data: [{ event: "assigned", assignee: { login: "helper" }, created_at: at[issue_number] }],
  });
  await take(f);
  assert.deepEqual(f.seen.unassigned, [{ number: 20, assignees: ["helper"] }]);
  assert.deepEqual(f.seen.comments.map((c) => c.number), [20, 10]);
  assert.match(f.seen.comments[0].body, /your limit is 2: #5, #10/);
  assert.match(f.seen.comments[1].body, /^Assigned to @helper\./);
});

test("an issue of a trusted author gets the trusted-contributor label", async () => {
  const seen = await opened({ others: [{ number: 2 }], trusted: ["newbie"] });
  assert.deepEqual(seen.labels, [{ number: 4, labels: ["trusted-contributor"] }]);
  assert.deepEqual(seen.comments, []);
  assert.deepEqual((await opened({ others: [{ number: 2 }] })).labels, []);
});

test("/approved from a trusted person is refused", async () => {
  const seen = await command({ handler: approve, body: "/approved", who: "helper", trusted: ["helper"] });
  assert.deepEqual(seen.labels, []);
  assert.match(seen.comments[0].body, /only maintainers can/);
});

test("/take gives a trusted person the limit of 10 with no merged PR", async () => {
  const held = Object.fromEntries(Array.from({ length: 2 }, (_, i) => [10 + i, { state: "open", assignees: [{ login: "helper" }] }]));
  const seen = await command({ handler: take, body: "/take", others: held, trusted: ["helper"] });
  assert.deepEqual(seen.assigned, [{ number: 4, assignees: ["helper"] }]);
});
