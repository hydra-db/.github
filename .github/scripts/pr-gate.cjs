const {
  APPROVED,
  OVERRIDE,
  hasLabel,
  fullLimits,
  isFirst,
  labelTrusted,
  loadRoster,
  maintainerCheck,
  mistakeLine,
  settings,
  welcomeText,
} = require("./common.cjs");

const CLOSING_REFERENCE = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s+#(\d+)\b/gi;
const AI_SECTION = /^#{2,6}\s*AI assistance\b/im;
const CAP_ACTIONS = ["opened", "reopened", "ready_for_review"];

/** List the issue numbers that a PR description closes with a keyword such as `Closes #12`.
 * @param body (string): the PR description.
 * @return (number[]): the issue numbers, without repeats, in the order they appear.
 */
const closingRefs = (body) => [...new Set([...(body || "").matchAll(CLOSING_REFERENCE)].map((m) => parseInt(m[1], 10)))];

/** Decide the gate result from the linked issues.
 * @param author (string): the PR author.
 * @param issues (object[]): the linked issues from the GitHub API; PRs and missing issues are already removed.
 * @return (object): `ok` true when one issue is approved and the author is its author or an assignee; else `notAssigned`, the first approved issue the author may not use, or null.
 */
const linkDecision = (author, issues) => {
  let notAssigned = null;
  for (const issue of issues) {
    if (!hasLabel(issue.labels, APPROVED)) continue;
    if (issue.user?.login === author || (issue.assignees || []).some((a) => a.login === author)) {
      return { ok: true, notAssigned: null };
    }
    notAssigned ??= issue.number;
  }
  return { ok: false, notAssigned };
};

/** Make the text that tells why a PR without a usable approved issue is closed.
 * @param notAssigned (number|null): an approved issue that the author is not assigned to.
 * @return (string): the reason.
 */
const gateReason = (notAssigned) =>
  notAssigned
    ? `Issue #${notAssigned} is approved, but you are not its author or an assignee. ` +
      "Comment `/take` on the issue to be assigned, then reopen this PR."
    : "This PR does not link an approved issue. Each PR must link an issue that has the " +
      `\`${APPROVED}\` label, with \`Closes #N\` in the description. Open an issue first. ` +
      "When a maintainer approves it with `/approved`, link it here and reopen this PR.";

const AI_REASON =
  "The **AI assistance** section is missing from the PR description. " +
  "Add it back from the PR template, and tell us if you used AI tools.";

/** Make the text that tells why a PR over the open-PR cap is closed.
 * @param count (number): the open PRs of the author.
 * @param max (number): the cap that applies to the author.
 * @param s (object): the settings.
 * @return (string): the reason.
 */
const capReason = (count, max, s) =>
  `You have ${count} open PRs, and your limit is ${max}. ` +
  `The limit is ${s.maxOpenNew} open PRs until your first PR is merged in this repository, and ${s.maxOpen} after that or for a trusted contributor. ` +
  "We closed this PR because it is your newest one. Get an open PR merged or closed first.";

/** Choose the PRs to close when an author is over the open-PR cap.
 * @param open (object[]): the open PRs of the author, with `number`, `created_at` and `labels`.
 * @param max (number): the cap.
 * @param gateStart (Date): PRs opened before this time are never closed by the cap.
 * @return (number[]): the newest PR numbers over the cap that may be closed, newest first.
 */
const capPlan = (open, max, gateStart) => {
  const over = open.length - max;
  if (over <= 0) return [];
  return open
    .filter((p) => new Date(p.created_at) >= gateStart && !hasLabel(p.labels, OVERRIDE))
    .map((p) => p.number)
    .sort((a, b) => b - a)
    .slice(0, over);
};

/** Join the parts of the one comment that the gate posts on a PR.
 * @param parts (object): `welcome` text or null, `reasons` (string[]), `closing` (boolean), and `discordUrl`.
 * @return (string): the comment, or an empty string when there is nothing to say.
 */
const composeComment = ({ welcome, reasons, closing, discordUrl }) => {
  const blocks = [];
  if (welcome) blocks.push(welcome);
  blocks.push(...reasons);
  if (closing) {
    blocks.push(`Maintainers: reopen this PR to override the gate. The PR then gets the \`${OVERRIDE}\` label.`);
    blocks.push(mistakeLine(discordUrl));
  }
  return blocks.join("\n\n");
};

const MARKER = "<!-- hydra-db-pr-gate -->";

/** Keep one gate comment on the PR: create it, or update it when the reasons change. A welcome in it stays.
 * @param github (object): the Octokit client.
 * @param context (object): the Actions context.
 * @param number (number): the PR number.
 * @param parts (object): the parts for `composeComment`.
 * @return (Promise<void>): nothing.
 */
const upsertGateComment = async (github, context, number, parts) => {
  const { owner, repo } = context.repo;
  const comments = await github.paginate(github.rest.issues.listComments, { owner, repo, issue_number: number, per_page: 100 });
  const old = comments.find((c) => c.user?.type === "Bot" && (c.body || "").startsWith(MARKER));
  const oldText = old ? old.body.slice(MARKER.length).trim() : "";
  const welcome = parts.welcome || (oldText.startsWith("Thank you for your first") ? oldText.split("\n\n")[0] : null);
  let text = composeComment({ ...parts, welcome });
  if (!old && !text) return;
  if (old && !parts.reasons.length && oldText !== (welcome || "")) {
    text = [welcome, "The PR now meets the contribution rules."].filter(Boolean).join("\n\n");
  }
  const body = `${MARKER}\n${text}`;
  if (old?.body === body) return;
  if (old) await github.rest.issues.updateComment({ owner, repo, comment_id: old.id, body });
  else await github.rest.issues.createComment({ owner, repo, issue_number: number, body });
};

/** Run the PR gate, the open-PR cap and the first-PR welcome on a pull_request_target event.
 * @param api (object): the github, context and core objects of actions/github-script.
 * @return (Promise<void>): nothing; sets the output `open` and fails the run when the PR does not meet the rules.
 */
const run = async ({ github, context, core }) => {
  const s = settings();
  const pr = context.payload.pull_request;
  const action = context.payload.action;
  const author = pr.user.login;
  const { owner, repo } = context.repo;
  core.setOutput("open", "true");

  if (pr.state !== "open") return core.info("PR is not open, nothing to do.");
  if (pr.user.type === "Bot") return core.info("Bot PR, exempt.");
  if (new Date(pr.created_at) < s.gateStart) return core.info("Opened before the gate start, exempt.");
  if (hasLabel(pr.labels, OVERRIDE)) return core.info(`Has ${OVERRIDE}, exempt.`);

  const roster = await loadRoster(github, context, core);
  const isMaintainer = maintainerCheck(github, context, roster, s.maintainerPermission);
  if (action === "reopened" && (await isMaintainer(context.payload.sender.login))) {
    await github.rest.issues.addLabels({ owner, repo, issue_number: pr.number, labels: [OVERRIDE] });
    return core.info(`Reopened by a maintainer, labelled ${OVERRIDE}.`);
  }
  const maintainer = await isMaintainer(author);
  if (action === "opened") await labelTrusted(github, context, roster, pr);
  const welcome =
    action === "opened" && !maintainer && (await isFirst(github, context, "pr", author, pr.number))
      ? welcomeText("pull request", author, repo, s.discordUrl)
      : null;

  const reasons = [];
  let closing = false;
  if (!maintainer) {
    const issues = [];
    for (const n of closingRefs(pr.body)) {
      try {
        const { data } = await github.rest.issues.get({ owner, repo, issue_number: n });
        if (!data.pull_request) issues.push(data);
      } catch (e) {
        if (e.status !== 404 && e.status !== 410) throw e;
        core.info(`#${n} does not exist.`);
      }    }
    const link = linkDecision(author, issues);
    if (!link.ok) {
      reasons.push(gateReason(link.notAssigned));
      closing = true;
    }
  }
  if (!closing && !AI_SECTION.test(pr.body || "")) reasons.push(AI_REASON);

  if (!closing && !maintainer && !pr.draft && CAP_ACTIONS.includes(action)) {
    const max = (await fullLimits(github, context, roster, author)) ? s.maxOpen : s.maxOpenNew;
    const open = await github.paginate(github.rest.search.issuesAndPullRequests, {
      q: `repo:${owner}/${repo} is:pr is:open -is:draft author:${author}`,
      per_page: 100,
    });
    if (!open.some((p) => p.number === pr.number)) open.push(pr);
    const toClose = capPlan(open, max, s.gateStart);
    for (const n of toClose) {
      if (n === pr.number) {
        reasons.push(capReason(open.length, max, s));
        closing = true;
        continue;
      }
      await github.rest.issues.createComment({
        owner,
        repo,
        issue_number: n,
        body: composeComment({ welcome: null, reasons: [capReason(open.length, max, s)], closing: true, discordUrl: s.discordUrl }),
      });
      await github.rest.pulls.update({ owner, repo, pull_number: n, state: "closed" });
    }
  }

  await upsertGateComment(github, context, pr.number, { welcome, reasons, closing, discordUrl: s.discordUrl });
  if (closing) {
    await github.rest.pulls.update({ owner, repo, pull_number: pr.number, state: "closed" });
    core.setOutput("open", "false");
  }
  if (reasons.length) core.setFailed(closing ? "PR closed by the contribution rules." : "PR description is not complete.");
  else core.info("PR gate passed.");
};

module.exports = run;
module.exports.AI_REASON = AI_REASON;
module.exports.capPlan = capPlan;
module.exports.closingRefs = closingRefs;
module.exports.composeComment = composeComment;
module.exports.linkDecision = linkDecision;
