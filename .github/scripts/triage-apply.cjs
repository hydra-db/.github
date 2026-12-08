const { APPROVED, OVERRIDE, loadRoster, maintainerCheck, mistakeLine, settings } = require("./common.cjs");

const MAX_LABELS = 4;
const MAX_RELATED = 5;
const MAX_NOTE = 600;
const PROTECTED = new Set([
  APPROVED,
  OVERRIDE,
  "pinned",
  "security",
  "stale",
  "has-open-pr",
  "waiting-for-author",
  "changes-requested",
]);

/** Parse the model answer and keep only what the rules allow.
 * @param raw (string): the structured output of the triage step.
 * @param facts (object): `kind` ("issue" or "pr"), `number`, `labels` (names in the repository), `issues` (number to { pr: boolean }), `maintainer` (boolean).
 * @return (object|null): `labels`, `close` ("none", "duplicate" or "spam"), `duplicateOf`, `related`, `note`; null when the answer is not usable.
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
    .filter((l) => typeof l === "string" && facts.labels.includes(l) && !PROTECTED.has(l))
    .slice(0, MAX_LABELS);
  const duplicateOf = facts.kind === "issue" && isIssue(r.duplicate_of) ? r.duplicate_of : null;
  let close = "none";
  if (!facts.maintainer && r.close === "spam") close = "spam";
  if (!facts.maintainer && r.close === "duplicate" && duplicateOf) close = "duplicate";
  const related = [...new Set(Array.isArray(r.related) ? r.related : [])]
    .filter((n) => isIssue(n) && n !== duplicateOf)
    .slice(0, MAX_RELATED);
  if (duplicateOf && close !== "duplicate") related.unshift(duplicateOf);
  const note =
    facts.kind === "pr" && r.pr_matches_issue === false && typeof r.pr_note === "string" && r.pr_note.trim()
      ? r.pr_note.trim().replace(/\s+/g, " ").replace(/@/g, "@\u200b").slice(0, MAX_NOTE)
      : "";
  return { labels, close, duplicateOf, related, note };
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
  if (p.close === "duplicate")
    return (
      `This issue looks like a duplicate of #${p.duplicateOf}, so we closed it. Add new details to #${p.duplicateOf}.\n\n` +
      `Duplicate of #${p.duplicateOf}\n\n${mistakeLine(discordUrl)}`
    );
  const blocks = [];
  if (p.related.length) blocks.push(`These issues look related: ${p.related.map((n) => `#${n}`).join(", ")}.`);
  if (p.note) blocks.push(`Triage note: this PR may not match the issue it links. ${p.note}`);
  return blocks.join("\n\n");
};

/** Apply the triage answer to the issue or PR: labels, one comment, and a close for clear duplicates or spam.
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
    if (got) issues[n] = { pr: !!got.data.pull_request };
  }
  const isMaintainer = maintainerCheck(github, context, await loadRoster(github, context, core), s.maintainerPermission);
  const maintainer = await isMaintainer(item.user.login);
  const p = plan(process.env.TRIAGE_RESULT || "", { kind, number, labels, issues, maintainer });
  if (!p) return core.warning("The triage answer is not valid JSON. Nothing applied.");
  core.info(`Triage plan: ${JSON.stringify(p)}`);

  if (p.labels.length) await github.rest.issues.addLabels({ owner, repo, issue_number: number, labels: p.labels });
  const body = commentFor(p, kind, s.discordUrl);
  if (body) await github.rest.issues.createComment({ owner, repo, issue_number: number, body });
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
module.exports.plan = plan;
module.exports.referencedNumbers = referencedNumbers;
