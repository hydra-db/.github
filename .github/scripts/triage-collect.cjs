const { mkdirSync, writeFileSync } = require("node:fs");
const { dirname } = require("node:path");
const { closingRefs } = require("./pr-gate.cjs");

const MAX_ISSUES = 400;
const SNIPPET = 160;
const MAX_PATCH = 60000;

/** Shorten text to one line of at most `max` characters.
 * @param text (string): the text.
 * @param max (number): the character limit.
 * @return (string): the shortened text.
 */
const oneLine = (text, max) => {
  const flat = (text || "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}...` : flat;
};

/** Build the Markdown file that the triage model reads. All text in it comes from the repository and is untrusted.
 * @param data (object): `item` (the issue or PR), `kind`, `labels`, `issues` (other issues), `linked` (issues a PR closes), `files` (PR files).
 * @return (string): the file content.
 */
const buildContext = ({ item, kind, labels, issues, linked = [], files = [] }) => {
  const out = [];
  out.push(`# ${kind === "pr" ? "Pull request" : "Issue"} #${item.number}`, "");
  out.push(`Author: ${item.user.login}`, `Title: ${item.title}`, "", "Body:", "```text", item.body || "", "```", "");
  out.push("# Labels in this repository", "");
  for (const l of labels) out.push(`- ${l.name}${l.description ? `: ${oneLine(l.description, 120)}` : ""}`);
  out.push("", "# Other issues (number, state, title, start of body)", "");
  for (const i of issues) out.push(`- #${i.number} [${i.state}] ${oneLine(i.title, 160)} :: ${oneLine(i.body, SNIPPET)}`);
  if (kind === "pr") {
    out.push("", "# Issues this PR says it closes", "");
    if (!linked.length) out.push("None.");
    for (const i of linked) out.push(`## #${i.number} ${i.title}`, "```text", i.body || "", "```", "");
    out.push("", "# Changed files", "");
    let budget = MAX_PATCH;
    for (const f of files) {
      out.push(`## ${f.filename} (+${f.additions} -${f.deletions})`);
      const patch = f.patch || "";
      if (patch && budget > 0) {
        out.push("```diff", patch.slice(0, budget), "```");
        budget -= patch.length;
      }
    }
    if (budget <= 0) out.push("", "The diff is longer than this file shows.");
  }
  return out.join("\n");
};

/** Collect the issue or PR, the repository labels and the other issues into a file for the triage model.
 * @param api (object): the github, context and core objects of actions/github-script.
 * @return (Promise<void>): nothing; sets the output `skip` to "true" when there is nothing to triage.
 */
const run = async ({ github, context, core }) => {
  const { owner, repo } = context.repo;
  const kind = context.payload.pull_request ? "pr" : "issue";
  const item = context.payload.pull_request || context.payload.issue;
  const path = process.env.TRIAGE_FILE;
  if (item.user.type === "Bot" || item.state !== "open") {
    core.setOutput("skip", "true");
    return core.info("Bot item or item not open, no triage.");
  }
  const labels = await github.paginate(github.rest.issues.listLabelsForRepo, { owner, repo, per_page: 100 });
  const issues = [];
  for await (const page of github.paginate.iterator(github.rest.issues.listForRepo, {
    owner,
    repo,
    state: "all",
    sort: "created",
    direction: "desc",
    per_page: 100,
  })) {
    issues.push(...page.data.filter((i) => !i.pull_request && i.number !== item.number));
    if (issues.length >= MAX_ISSUES) break;
  }
  const linked = [];
  let files = [];
  if (kind === "pr") {
    for (const n of closingRefs(item.body)) {
      const got = await github.rest.issues.get({ owner, repo, issue_number: n }).catch(() => null);
      if (got && !got.data.pull_request) linked.push(got.data);
    }
    files = await github.paginate(github.rest.pulls.listFiles, { owner, repo, pull_number: item.number, per_page: 100 });
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildContext({ item, kind, labels, issues: issues.slice(0, MAX_ISSUES), linked, files }));
  core.setOutput("skip", "false");
  core.setOutput("kind", kind);
};

module.exports = run;
module.exports.buildContext = buildContext;
