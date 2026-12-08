const { hasLabel } = require("./common.cjs");

const WAITING = "waiting-on-author";
const REVIEW = "waiting-on-review";

/** Mark a PR as waiting on review when it is opened, pushed to, made ready, or a review is requested again.
 * @param api (object): the github, context and core objects of actions/github-script.
 * @return (Promise<void>): nothing.
 */
module.exports = async ({ github, context, core }) => {
  const { owner, repo } = context.repo;
  const number = context.payload.pull_request.number;
  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: number });
  if (pr.state !== "open" || pr.draft) return core.info("PR is closed or a draft, no status label.");
  await github.rest.issues
    .createLabel({ owner, repo, name: REVIEW, color: "0E8A16", description: "A maintainer must review this PR." })
    .catch(() => {});
  if (!hasLabel(pr.labels, REVIEW)) await github.rest.issues.addLabels({ owner, repo, issue_number: number, labels: [REVIEW] });
  if (hasLabel(pr.labels, WAITING)) await github.rest.issues.removeLabel({ owner, repo, issue_number: number, name: WAITING });
};
