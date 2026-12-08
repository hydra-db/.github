const { APPROVED, loadRoster, maintainerCheck, settings } = require("./common.cjs");

const DAY = 24 * 60 * 60 * 1000;

const QUERY = `query($owner: String!, $repo: String!, $label: String!, $after: String) {
  repository(owner: $owner, name: $repo) {
    issues(states: OPEN, labels: [$label], first: 50, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number
        assignees(first: 10) { nodes { login } }
        closedByPullRequestsReferences(first: 20, includeClosedPrs: false) { nodes { state } }
        timelineItems(itemTypes: [ASSIGNED_EVENT], last: 50) {
          nodes { ... on AssignedEvent { createdAt assignee { ... on User { login } } } }
        }
      }
    }
  }
}`;

/** List the assignees whose claim on an approved issue has run out: assigned at least `days` ago and no open PR links the issue.
 * @param issue (object): the issue from QUERY.
 * @param now (number): the current time in milliseconds.
 * @param days (number): how long a claim lasts.
 * @return (object[]): `login` and `since` (the assignment time) of each expired claim, maintainers not yet removed.
 */
const expiredClaims = (issue, now, days) => {
  if (issue.closedByPullRequestsReferences.nodes.some((p) => p.state === "OPEN")) return [];
  const since = {};
  for (const e of issue.timelineItems.nodes) {
    if (e.assignee?.login) since[e.assignee.login] = e.createdAt;
  }
  return issue.assignees.nodes
    .map((a) => ({ login: a.login, since: since[a.login] }))
    .filter((c) => c.since && now - new Date(c.since).getTime() >= days * DAY);
};

/** Remove expired claims: a non-maintainer stays assigned to an approved issue for `CLAIM_DAYS` days without an open PR that links it.
 * @param api (object): the github, context and core objects of actions/github-script.
 * @return (Promise<void>): nothing.
 */
const run = async ({ github, context, core }) => {
  const s = settings();
  const { owner, repo } = context.repo;
  const isMaintainer = maintainerCheck(github, context, await loadRoster(github, context, core), s.maintainerPermission);
  const now = Date.now();
  let after = null;
  do {
    const conn = (await github.graphql(QUERY, { owner, repo, label: APPROVED, after })).repository.issues;
    for (const issue of conn.nodes) {
      for (const claim of expiredClaims(issue, now, s.claimDays)) {
        if (await isMaintainer(claim.login)) continue;
        await github.rest.issues.removeAssignees({ owner, repo, issue_number: issue.number, assignees: [claim.login] });
        await github.rest.issues.createComment({
          owner,
          repo,
          issue_number: issue.number,
          body:
            `@${claim.login}, we removed your assignment. No open PR links this issue ${s.claimDays} days after you took it. ` +
            "The issue is free to `/take` again. You can also `/take` it again yourself when you are ready to open a PR.",
        });
        core.info(`#${issue.number}: claim of ${claim.login} from ${claim.since} expired.`);
      }
    }
    after = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
  } while (after);
};

module.exports = run;
module.exports.expiredClaims = expiredClaims;
