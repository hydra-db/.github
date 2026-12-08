const { isFirst, labelTrusted, loadRoster, maintainerCheck, settings, welcomeText } = require("./common.cjs");

/** Label an issue of a trusted author, and post one welcome comment on the first issue of an author in the repository.
 * @param api (object): the github, context and core objects of actions/github-script.
 * @return (Promise<void>): nothing.
 */
module.exports = async ({ github, context, core }) => {
  const s = settings();
  const issue = context.payload.issue;
  const author = issue.user.login;
  const { owner, repo } = context.repo;
  if (issue.user.type === "Bot") return core.info("Bot issue, no welcome.");
  const roster = await loadRoster(github, context, core);
  await labelTrusted(github, context, roster, issue);
  const isMaintainer = maintainerCheck(github, context, roster, s.maintainerPermission);
  if (await isMaintainer(author)) return core.info("Maintainer issue, no welcome.");
  if (!(await isFirst(github, context, "issue", author, issue.number))) return core.info("Not the first issue of the author.");
  await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: issue.number,
    body: welcomeText("issue", author, repo, s.discordUrl),
  });
};
