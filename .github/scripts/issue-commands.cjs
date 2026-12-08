const { APPROVED, LATER, fullLimits, hasLabel, loadRoster, maintainerCheck, settings } = require("./common.cjs");

const APPROVE_COMMAND = /^\/approved(?:\s|$)/;
const TAKE_COMMAND = /^\/take(?:\s|$)/;

/** Make helpers to reply on the issue of an issue_comment event.
 * @param github (object): the Octokit client.
 * @param context (object): the Actions context.
 * @return (object): `reply(text)` and `react(content)`.
 */
const responders = (github, context) => {
  const { owner, repo } = context.repo;
  return {
    reply: (body) => github.rest.issues.createComment({ owner, repo, issue_number: context.payload.issue.number, body }),
    react: (content) =>
      github.rest.reactions.createForIssueComment({ owner, repo, comment_id: context.payload.comment.id, content }),
  };
};

/** Handle `/approved`: a maintainer adds the approved-for-pr label to the issue.
 * @param api (object): the github, context and core objects of actions/github-script.
 * @return (Promise<void>): nothing.
 */
const approve = async ({ github, context, core }) => {
  const s = settings();
  const { owner, repo } = context.repo;
  const { issue, comment } = context.payload;
  if (issue.pull_request || !APPROVE_COMMAND.test(comment.body.trim())) return core.info("Not an /approved command on an issue.");
  const commenter = comment.user.login;
  const { reply, react } = responders(github, context);
  const isMaintainer = maintainerCheck(github, context, await loadRoster(github, context, core), s.maintainerPermission);
  if (!(await isMaintainer(commenter))) {
    await react("-1");
    await reply(`@${commenter} only maintainers can \`/approved\` an issue.`);
    return;
  }
  try {
    await github.rest.issues.getLabel({ owner, repo, name: APPROVED });
  } catch (e) {
    await github.rest.issues.createLabel({
      owner,
      repo,
      name: APPROVED,
      color: "0E8A16",
      description: "A maintainer approved this issue. A PR can now link it.",
    });
  }
  await github.rest.issues.addLabels({ owner, repo, issue_number: issue.number, labels: [APPROVED] });
  for (const name of LATER.filter((l) => hasLabel(issue.labels, l))) {
    await github.rest.issues.removeLabel({ owner, repo, issue_number: issue.number, name });
  }
  await react("+1");
  const take = issue.assignees?.length ? "" : " Anyone else can comment `/take` on this issue to be assigned.";
  await reply(
    `Approved by @${commenter}. @${issue.user.login} or an assignee of this issue can now open a PR ` +
      `that links it with \`Closes #${issue.number}\`.${take}`,
  );
};

/** Handle `/take`: assign the commenter to an approved issue that has no assignee.
 * @param api (object): the github, context and core objects of actions/github-script.
 * @return (Promise<void>): nothing.
 */
const take = async ({ github, context, core }) => {
  const s = settings();
  const { owner, repo } = context.repo;
  const { issue, comment } = context.payload;
  if (issue.pull_request || !TAKE_COMMAND.test(comment.body.trim())) return core.info("Not a /take command on an issue.");
  const who = comment.user.login;
  const { reply } = responders(github, context);
  const { data: live } = await github.rest.issues.get({ owner, repo, issue_number: issue.number });
  if (live.state !== "open") return reply(`@${who} this issue is closed.`);
  if (!hasLabel(live.labels, APPROVED))
    return reply(`@${who} this issue is not approved yet. A maintainer must approve it before you can take it.`);
  if (live.assignees.some((a) => a.login === who)) return;
  if (live.assignees.length)
    return reply(`@${who} this issue is already assigned to @${live.assignees.map((a) => a.login).join(", @")}.`);

  const max = (await fullLimits(github, context, await loadRoster(github, context, core), who)) ? s.maxAssigned : s.maxAssignedNew;
  const heldBy = async () =>
    (await github.paginate(github.rest.issues.listForRepo, { owner, repo, state: "open", assignee: who, per_page: 100 })).filter(
      (i) => !i.pull_request,
    );
  const held = await heldBy();
  const limitText = (n, list) =>
    `@${who} you already have ${n} open assigned issues, and your limit is ${max}: ` +
    `${list.map((i) => `#${i.number}`).join(", ")}. The limit is ${s.maxAssignedNew} until your first PR is merged ` +
    `in this repository, and ${s.maxAssigned} after that or for a trusted contributor. Finish or drop one first.`;
  if (held.length >= max) return reply(limitText(held.length, held));

  await github.rest.issues.addAssignees({ owner, repo, issue_number: issue.number, assignees: [who] });
  const { data } = await github.rest.issues.get({ owner, repo, issue_number: issue.number });
  if (!data.assignees.some((a) => a.login === who))
    return reply(`@${who} GitHub did not accept the assignment. A maintainer will assign you.`);
  const unassign = () => github.rest.issues.removeAssignees({ owner, repo, issue_number: issue.number, assignees: [who] });
  const others = data.assignees.map((a) => a.login).filter((l) => l !== who);
  if (others.length) {
    const comments = await github.paginate(github.rest.issues.listComments, { owner, repo, issue_number: issue.number, per_page: 100 });
    const first = comments.find((c) => TAKE_COMMAND.test((c.body || "").trim()) && data.assignees.some((a) => a.login === c.user?.login));
    if (first && first.user.login !== who) {
      await unassign();
      return reply(`@${who} @${first.user.login} took this issue first.`);
    }
  }
  const after = await heldBy();
  if (after.length > max) {
    const since = async (n) => {
      const events = await github.paginate(github.rest.issues.listEvents, { owner, repo, issue_number: n, per_page: 100 });
      const mine = events.filter((e) => e.event === "assigned" && e.assignee?.login === who);
      return mine.length ? new Date(mine[mine.length - 1].created_at).getTime() : 0;
    };
    const order = [];
    for (const i of after) order.push({ number: i.number, at: await since(i.number) });
    order.sort((a, b) => a.at - b.at || a.number - b.number);
    const kept = order.slice(0, max).map((o) => ({ number: o.number }));
    for (const { number } of order.slice(max)) {
      const { data: current } = await github.rest.issues.get({ owner, repo, issue_number: number });
      if (!current.assignees.some((a) => a.login === who)) continue;
      await github.rest.issues.removeAssignees({ owner, repo, issue_number: number, assignees: [who] });
      await github.rest.issues.createComment({ owner, repo, issue_number: number, body: limitText(kept.length, kept) });
    }
    if (!kept.some((o) => o.number === issue.number)) return;
  }
  await reply(
    `Assigned to @${who}. Open a PR with \`Closes #${issue.number}\` within ${s.claimDays} days, ` +
      "or the assignment is removed and the issue is free to `/take` again.",
  );
};

module.exports = { approve, take, APPROVE_COMMAND, TAKE_COMMAND };
