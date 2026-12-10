const { APPROVED, LATER, OVERRIDE, TRUSTED, commentOnce, hasLabel, isTrusted, loadRoster, maintainerCheck, mistakeLine, settings } = require("./common.cjs");

const MAX_LABELS = 4;
const MAX_RELATED = 5;
const MAX_NOTE = 600;
const MAX_SUMMARY = 500;
const HOT_PATH = "hot-path";
const SECURITY = "security";
const LABEL_SPECS = {
  [HOT_PATH]: { color: "B60205", description: "Touches a core hot path. The team was told in Slack." },
  [SECURITY]: { color: "B60205", description: "May be a security problem. The team was told in Slack." },
};
const PROTECTED = new Set([
  APPROVED,
  OVERRIDE,
  TRUSTED,
  HOT_PATH,
  ...LATER,
  "pinned",
  SECURITY,
  "stale",
  "has-open-pr",
  "waiting-on-author",
  "waiting-on-review",
  "needs-rebase",
  "metrics",
  // Gate labels that repositories read to skip their own checks (selfgraph precheck): never from the model.
  "tests-ok",
  "size-ok",
]);

/** Parse the model answer and keep only what the rules allow.
 * @param raw (string): the structured output of the triage step.
 * @param facts (object): `kind` ("issue" or "pr"), `number`, `labels` (names in the repository), `issues` (number to { pr: boolean, open: boolean }), `maintainer` (boolean), `trusted` (boolean, never closed as spam), `hotPathEnabled` (boolean),
 *   `itemSecurity` (boolean, the item already has the security label), `allowed` (string[] or null, the only labels triage may add; null allows every label not protected).
 * @return (object|null): `labels`, `close` ("none", "duplicate", "spam" or "question"), `duplicateOf`, `related`, `note`, `security`,
 *   `securitySummary`, `hotPath`, `summary`; null when the answer is not usable. A security item is never closed and gets no free text note.
 */
const plan = (raw, facts) => {
  let r;
  try {
    r = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!r || typeof r !== "object") return null;
  const isIssue = (n) => Number.isInteger(n) && n !== facts.number && facts.issues[n] && !facts.issues[n].pr;
  const labels = [...new Set(Array.isArray(r.labels) ? r.labels : [])]
    .filter((l) => typeof l === "string" && facts.labels.includes(l) && !PROTECTED.has(l) && (!facts.allowed || facts.allowed.includes(l)))
    .slice(0, MAX_LABELS);
  const duplicateOf = facts.kind === "issue" && isIssue(r.duplicate_of) ? r.duplicate_of : null;
  const security = r.security === true || !!facts.itemSecurity;
  let close = "none";
  if (!security && !facts.maintainer && !facts.trusted && r.close === "spam") close = "spam";
  // Close only as a duplicate of an older issue that is still open. A closed target may itself be a duplicate of this one.
  const canCloseAsDuplicate = duplicateOf && facts.issues[duplicateOf].open && duplicateOf < facts.number;
  if (!security && !facts.maintainer && r.close === "duplicate" && canCloseAsDuplicate) close = "duplicate";
  if (!security && !facts.maintainer && r.close === "question" && facts.kind === "issue") close = "question";
  const related = [...new Set(Array.isArray(r.related) ? r.related : [])]
    .filter((n) => isIssue(n) && n !== duplicateOf)
    .slice(0, MAX_RELATED);
  if (duplicateOf && close !== "duplicate") related.unshift(duplicateOf);
  const note =
    !security && facts.kind === "pr" && r.pr_matches_issue === false && typeof r.pr_note === "string" && r.pr_note.trim()
      ? r.pr_note.trim().replace(/\s+/g, " ").replace(/@/g, "@\u200b").slice(0, MAX_NOTE)
      : "";
  const lines = (text, max) =>
    typeof text === "string" ? text.trim().split("\n").map((l) => l.trim()).filter(Boolean).slice(0, max).join("\n").slice(0, MAX_SUMMARY) : "";
  const hotPath = !!facts.hotPathEnabled && r.hot_path === true && close === "none";
  return {
    labels,
    close,
    duplicateOf,
    related,
    note,
    security,
    securitySummary: security ? lines(r.security_summary, 2) : "",
    hotPath,
    summary: hotPath ? lines(r.hot_path_summary, 3) : "",
  };
};

/** Read the caller's allowed-labels input. Label names can have spaces, so names are split on commas and newlines.
 * @param raw (string|undefined): the input.
 * @return (string[]|null): the names, or null when the input is empty (every label that is not protected is allowed).
 */
const allowedLabels = (raw) => {
  const names = (raw || "").split(/[,\n]/).map((l) => l.trim()).filter(Boolean);
  return names.length ? names : null;
};

/** List the issue numbers that a raw triage answer refers to, so that only those are looked up.
 * @param raw (string): the structured output of the triage step.
 * @return (number[]): at most 1 + MAX_RELATED * 2 positive integers.
 */
const referencedNumbers = (raw) => {
  try {
    const r = JSON.parse(raw);
    const all = [r.duplicate_of, ...(Array.isArray(r.related) ? r.related.slice(0, MAX_RELATED * 2) : [])];
    return [...new Set(all.filter((n) => Number.isInteger(n) && n > 0))];
  } catch {
    return [];
  }
};

/** Make the one comment that triage posts, or an empty string.
 * @param p (object): the result of `plan`.
 * @param kind (string): "issue" or "pr".
 * @param discordUrl (string): the Discord invite link.
 * @return (string): the comment.
 */
const commentFor = (p, kind, discordUrl) => {
  const noun = kind === "pr" ? "PR" : "issue";
  if (p.close === "spam") return `We closed this ${noun} because it looks like spam.\n\n${mistakeLine(discordUrl)}`;
  if (p.close === "question")
    return (
      `Thank you for the question. Please ask questions in our Discord server (${discordUrl}). ` +
      "Issues are for bug reports and feature requests, so we closed this one.\n\n" +
      mistakeLine(discordUrl)
    );
  if (p.close === "duplicate")
    return (
      `This issue looks like a duplicate of #${p.duplicateOf}, so we closed it. Add new details to #${p.duplicateOf}.\n\n` +
      `Duplicate of #${p.duplicateOf}\n\n${mistakeLine(discordUrl)}`
    );
  const blocks = [];
  if (p.security)
    blocks.push(
      `This ${noun} may be about a security problem. Do not post more details about it here. ` +
        "Report security problems privately: use **Report a vulnerability** on the **Security** tab of this repository, " +
        "or follow the steps in SECURITY.md. A maintainer will look at it.",
    );
  if (p.related.length) blocks.push(`These issues look related: ${p.related.map((n) => `#${n}`).join(", ")}.`);
  if (p.note) blocks.push(`Triage note: this PR may not match the issue it links. ${p.note}`);
  return blocks.join("\n\n");
};

/** Make the one Slack message for a security or hot path item. Text from the item is escaped, so it cannot form links or mentions.
 * @param m (object): `repo` (owner/name), `kind`, `number`, `url`, `title`, `security` and `hotPath` (booleans), `securitySummary`,
 *   `summary` (the hot path summary), `mentions` (Slack user IDs, tagged only for hot path).
 * @return (object): the incoming webhook payload.
 */
const slackMessage = ({ repo, kind, number, url, title, security, hotPath, securitySummary, summary, mentions }) => {
  const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const what = [security && "Security", hotPath && (security ? "hot path" : "Hot path")].filter(Boolean).join(" and ");
  const lines = [`${security ? "<!channel> " : ""}${what} ${kind === "pr" ? "PR" : "issue"} in ${esc(repo)}: <${url}|#${number} ${esc(title)}>`];
  if (security) lines.push(esc(securitySummary || "Triage marked this item as a possible security problem."));
  if (hotPath) lines.push(esc(summary || "Triage marked this item as hot path."));
  const tags = hotPath ? mentions.map((id) => `<@${id}>`).join(" ") : "";
  lines.push(tags ? `${tags} please take a look.` : "Please take a look.");
  return { text: lines.join("\n") };
};

/** Make the hidden marker that records a delivered Slack message for one alert kind.
 * @param name (string): "security" or "hot-path".
 * @return (string): an HTML comment.
 */
const sentMarker = (name) => `<!-- hydra-db-slack-sent: ${name} -->`;

/** Post a message to the Slack incoming webhook in SLACK_OSS_WEBHOOK_URL. The URL is never logged.
 * @param payload (object): the webhook payload.
 * @param core (object): the Actions core module.
 * @return (Promise<boolean>): true when Slack accepted the message.
 */
const postSlack = async (payload, core) => {
  const url = process.env.SLACK_OSS_WEBHOOK_URL;
  if (!url) {
    core.info("SLACK_OSS_WEBHOOK_URL is not set. Slack message skipped.");
    return false;
  }
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    if (!res.ok) core.warning(`Slack webhook answered HTTP ${res.status}.`);
    return res.ok;
  } catch {
    core.warning("Slack webhook request failed.");
    return false;
  }
};

/** Apply the triage answer to the issue or PR: labels, one Slack message for security or hot path, one comment, and a close for clear duplicates or spam.
 * @param api (object): the github, context and core objects of actions/github-script.
 * @return (Promise<void>): nothing.
 */
const run = async ({ github, context, core }) => {
  const s = settings();
  const { owner, repo } = context.repo;
  const kind = context.payload.pull_request ? "pr" : "issue";
  const number = (context.payload.pull_request || context.payload.issue).number;
  const { data: item } = await github.rest.issues.get({ owner, repo, issue_number: number });
  if (item.state !== "open") return core.info("Item is not open any more, nothing to apply.");
  const labels = (await github.paginate(github.rest.issues.listLabelsForRepo, { owner, repo, per_page: 100 })).map((l) => l.name);
  const issues = {};
  for (const n of referencedNumbers(process.env.TRIAGE_RESULT || "")) {
    const got = await github.rest.issues.get({ owner, repo, issue_number: n }).catch(() => null);
    if (got) issues[n] = { pr: !!got.data.pull_request, open: got.data.state === "open" };
  }
  const roster = await loadRoster(github, context, core);
  const isMaintainer = maintainerCheck(github, context, roster, s.maintainerPermission);
  const maintainer = await isMaintainer(item.user.login);
  const trusted = isTrusted(roster, item.user.login);
  const hotPathEnabled = !!(process.env.HOT_PATH_AREAS || "").trim();
  const itemSecurity = hasLabel(item.labels, SECURITY);
  const allowed = allowedLabels(process.env.TRIAGE_ALLOWED_LABELS);
  const p = plan(process.env.TRIAGE_RESULT || "", { kind, number, labels, issues, maintainer, trusted, hotPathEnabled, itemSecurity, allowed });
  if (!p) return core.warning("The triage answer is not valid JSON. Nothing applied.");
  core.info(
    `Triage plan: labels [${p.labels}], close ${p.close}, related [${p.related}], note ${!!p.note}, security ${p.security}, hot path ${p.hotPath}.`,
  );

  if (p.labels.length) await github.rest.issues.addLabels({ owner, repo, issue_number: number, labels: p.labels });
  const comments = await github.paginate(github.rest.issues.listComments, { owner, repo, issue_number: number, per_page: 100 });
  const delivered = (name) => comments.some((c) => c.user?.type === "Bot" && (c.body || "").includes(sentMarker(name)));
  const protect = [p.security && SECURITY, p.hotPath && HOT_PATH].filter((name) => name && !hasLabel(item.labels, name));
  for (const name of protect) await github.rest.issues.createLabel({ owner, repo, name, ...LABEL_SPECS[name] }).catch(() => {});
  if (protect.length) await github.rest.issues.addLabels({ owner, repo, issue_number: number, labels: protect });
  const alertSecurity = p.security && !delivered(SECURITY);
  const alertHot = p.hotPath && !delivered(HOT_PATH);
  const alerts = [alertSecurity && SECURITY, alertHot && HOT_PATH].filter(Boolean);
  let markers = "";
  if (alerts.length) {
    const mentions = (process.env.SLACK_MENTIONS || "").split(/[\s,]+/).filter((id) => /^[UW][A-Z0-9]+$/.test(id));
    const sent = await postSlack(
      slackMessage({
        repo: `${owner}/${repo}`,
        kind,
        number,
        url: item.html_url,
        title: item.title,
        security: alertSecurity,
        hotPath: alertHot,
        securitySummary: p.securitySummary,
        summary: p.summary,
        mentions,
      }),
      core,
    );
    if (sent) markers = alerts.map(sentMarker).join("\n");
    core.info(sent ? `Slack message sent for [${alerts}].` : `No Slack message for [${alerts}]; a rerun tries again.`);
  }
  let body = commentFor(p, kind, s.discordUrl);
  if (markers) body = `${body || "We told the maintainers about this item."}\n\n${markers}`;
  if (body) await commentOnce(github, context, number, body);
  if (p.close === "none") return;
  if (kind === "pr") {
    await github.rest.pulls.update({ owner, repo, pull_number: number, state: "closed" });
    return;
  }
  const reason = p.close === "duplicate" ? "duplicate" : "not_planned";
  await github.rest.issues
    .update({ owner, repo, issue_number: number, state: "closed", state_reason: reason })
    .catch(() => github.rest.issues.update({ owner, repo, issue_number: number, state: "closed", state_reason: "not_planned" }));
};

module.exports = run;
module.exports.commentFor = commentFor;
module.exports.allowedLabels = allowedLabels;
module.exports.plan = plan;
module.exports.referencedNumbers = referencedNumbers;
module.exports.slackMessage = slackMessage;
