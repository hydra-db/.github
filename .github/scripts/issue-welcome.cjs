const { isFirst, loadRoster, maintainerCheck, settings, welcomeText } = require("./common.cjs");

/** Post one welcome comment on the first issue of an author in the repository.
 * @param api (object): the github, context and core objects of actions/github-script.
 * @return (Promise<void>): nothing.
 */
module.exports = async ({ github, context, core }) => {
  const s = settings();
  const issue = context.payload.issue;
  const author = issue.user.login;
  const { owner, repo } = context.repo;
  if (issue.user.type === "Bot") return core.info("Bot issue, no welcome.");
  const isMaintainer = maintainerCheck(github, context, await loadRoster(github, context, core), s.maintainerPermission);
  if (await isMaintainer(author)) return core.info("Maintainer issue, no welcome.");
  if (!(await isFirst(github, context, "issue", author, issue.number))) return core.info("Not the first issue of the author.");
  await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: issue.number,
    body: welcomeText("issue", author, repo, s.discordUrl),
  });
};
