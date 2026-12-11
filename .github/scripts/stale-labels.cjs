const { APPROVED, LATER, hasLabel, loadRoster, maintainerCheck, settings } = require("./common.cjs");

const HAS_OPEN_PR = "has-open-pr";
const WAITING = "waiting-on-author";
const REVIEW = "waiting-on-review";
const REBASE = "needs-rebase";
// The issue labels that stale.yml exempts (exempt-issue-labels, with approved-for-pr). An issue with one of them
// never gets waiting-on-author, so the label pass does not fight a maintainer who exempted it.
const EXEMPT = [HAS_OPEN_PR, ...LATER, "pinned", "security"];
const REBASE_TEXT =
  "This PR has merge conflicts with the base branch. Rebase it or merge the base branch into it, then push.";

const LABELS = {
  [HAS_OPEN_PR]: { color: "1D76DB", description: "An assignee has an open PR for this approved issue. The stale bot skips it." },
  [WAITING]: { color: "FBCA04", description: "The author must reply or push. The stale bot closes it if nothing happens." },
  [REVIEW]: { color: "0E8A16", description: "A maintainer must review this PR." },
  [REBASE]: { color: "D93F0B", description: "The PR has merge conflicts with the base branch." },
  "stale-rebase": { color: "EDEDED", description: "The PR has merge conflicts and no activity. The stale bot closes it if nothing happens." },
  later: { color: "C5DEF5", description: "Valid, but we do not want it now. The stale bot skips it." },
  "needs-design": { color: "C5DEF5", description: "Valid, but it needs a design first. The stale bot skips it." },
};

const ISSUES_QUERY = `query($owner: String!, $repo: String!, $after: String) {
  repository(owner: $owner, name: $repo) {
    issues(states: OPEN, first: 50, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number
        author { login }
        labels(first: 50) { nodes { name } }
        assignees(first: 10) { nodes { login } }
        closedByPullRequestsReferences(first: 20, includeClosedPrs: false) { nodes { state author { login } } }
        comments(last: 30) { nodes { body author { login __typename } } }
      }
    }
  }
}`;

const PRS_QUERY = `query($owner: String!, $repo: String!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequests(states: OPEN, first: 50, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number
        author { login }
        isDraft
        mergeable
        labels(first: 50) { nodes { name } }
        headRefOid
        latestOpinionatedReviews(first: 20) { nodes { state commit { oid } } }
      }
    }
  }
}`;

/** Tell whether an approved issue has an assignee with an open PR that closes it.
 * @param issue (object): the issue from ISSUES_QUERY.
 * @return (boolean): true when the issue must get the has-open-pr label.
 */
const hasOpenPr = (issue) => {
  if (!hasLabel(issue.labels.nodes, APPROVED)) return false;
  const assignees = issue.assignees.nodes.map((a) => a.login);
  return issue.closedByPullRequestsReferences.nodes.some((p) => p.state === "OPEN" && assignees.includes(p.author?.login));
};

/** Find the author of the last comment that is not from a bot and is not a slash command such as `/approved`.
 * @param issue (object): the issue from ISSUES_QUERY.
 * @return (string|null): the login, or null when no person commented.
 */
const lastHumanCommenter = (issue) => {
  const people = issue.comments.nodes.filter(
    (c) => c.author && c.author.__typename !== "Bot" && !(c.body || "").trim().startsWith("/"),
  );
  return people.length ? people[people.length - 1].author.login : null;
};

/** Tell whether a PR waits for a push: a request for changes was made on the commit that is still the PR head.
 * @param pr (object): the PR from PRS_QUERY.
 * @return (boolean): true when the PR must get the changes-requested label.
 */
const waitsForPush = (pr) =>
  pr.latestOpinionatedReviews.nodes.some((r) => r.state === "CHANGES_REQUESTED" && r.commit?.oid === pr.headRefOid);

/** Decide the status labels of an open PR from its review state and its merge state.
 * A maintainer's PR never gets waiting-on-author or needs-rebase: the stale jobs close only PRs with those labels.
 * @param pr (object): the PR from PRS_QUERY.
 * @param maintainer (boolean): whether the PR author is a maintainer.
 * @return (object): label name to boolean; needs-rebase is absent while GitHub has not computed the merge state.
 */
const prStatus = (pr, maintainer = false) => {
  const author = waitsForPush(pr);
  const wanted = { [WAITING]: author && !maintainer, [REVIEW]: !author && !pr.isDraft };
  if (maintainer) wanted[REBASE] = false;
  else if (pr.mergeable === "CONFLICTING") wanted[REBASE] = true;
  else if (pr.mergeable === "MERGEABLE") wanted[REBASE] = false;
  return wanted;
};

/** Compare the labels an item has with the labels it must have.
 * @param labels (object[]): the current labels.
 * @param wanted (object): label name to boolean.
 * @return (object): `add` and `remove`, the label names to change.
 */
const labelChanges = (labels, wanted) => {
  const add = [];
  const remove = [];
  for (const [name, want] of Object.entries(wanted)) {
    const has = hasLabel(labels, name);
    if (want && !has) add.push(name);
    if (!want && has) remove.push(name);
  }
  return { add, remove };
};

/** Read every page of a GraphQL connection.
 * @param github (object): the Octokit client.
 * @param query (string): the query, with `$after` and a `pageInfo`.
 * @param vars (object): the other variables.
 * @param pick (function): returns the connection from the response.
 * @return (Promise<object[]>): all nodes.
 */
const allNodes = async (github, query, vars, pick) => {
  const nodes = [];
  let after = null;
  do {
    const conn = pick(await github.graphql(query, { ...vars, after }));
    nodes.push(...conn.nodes);
    after = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
  } while (after);
  return nodes;
};

/** Set the labels that the stale step reads: has-open-pr and waiting-on-author on issues; waiting-on-author,
 * waiting-on-review and needs-rebase on PRs. A PR that gets needs-rebase also gets one comment. Maintainer PRs
 * and approved-for-pr issues are never marked for closing.
 * @param api (object): the github, context and core objects of actions/github-script.
 * @return (Promise<void>): nothing.
 */
const run = async ({ github, context, core }) => {
  const s = settings();
  const { owner, repo } = context.repo;
  const isMaintainer = maintainerCheck(github, context, await loadRoster(github, context, core), s.maintainerPermission);
  for (const [name, spec] of Object.entries(LABELS)) {
    await github.rest.issues.createLabel({ owner, repo, name, ...spec }).catch(() => {});
  }
  const apply = async (number, { add, remove }) => {
    if (add.length) await github.rest.issues.addLabels({ owner, repo, issue_number: number, labels: add });
    for (const name of remove) await github.rest.issues.removeLabel({ owner, repo, issue_number: number, name });
    if (add.length || remove.length) core.info(`#${number}: add [${add}] remove [${remove}]`);
  };

  const issues = await allNodes(github, ISSUES_QUERY, { owner, repo }, (r) => r.repository.issues);
  for (const issue of issues) {
    const author = issue.author?.login;
    const last = lastHumanCommenter(issue);
    // An approved issue waits for a PR, not for a reply: it is never marked, so stale never closes it.
    const waiting =
      !hasLabel(issue.labels.nodes, APPROVED) &&
      !EXEMPT.some((name) => hasLabel(issue.labels.nodes, name)) &&
      !!author &&
      !!last &&
      last !== author &&
      !(await isMaintainer(author)) &&
      (await isMaintainer(last));
    await apply(issue.number, labelChanges(issue.labels.nodes, { [HAS_OPEN_PR]: hasOpenPr(issue), [WAITING]: waiting }));
  }
  const prs = await allNodes(github, PRS_QUERY, { owner, repo }, (r) => r.repository.pullRequests);
  for (const pr of prs) {
    const author = pr.author?.login;
    const change = labelChanges(pr.labels.nodes, prStatus(pr, !!author && (await isMaintainer(author))));
    await apply(pr.number, change);
    if (change.add.includes(REBASE)) {
      await github.rest.issues.createComment({ owner, repo, issue_number: pr.number, body: REBASE_TEXT });
    }
  }
};

module.exports = run;
module.exports.EXEMPT = EXEMPT;
module.exports.hasOpenPr = hasOpenPr;
module.exports.labelChanges = labelChanges;
module.exports.lastHumanCommenter = lastHumanCommenter;
module.exports.waitsForPush = waitsForPush;
module.exports.prStatus = prStatus;
