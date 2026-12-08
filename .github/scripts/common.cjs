const DEFAULT_DISCORD_URL = "https://discord.gg/HcBKJHXmnu";
const APPROVED = "approved-for-pr";
const TRUSTED = "trusted-contributor";
const LATER = ["later", "needs-design"];
const OVERRIDE = "gate-override";
const PERMISSION_RANK = { none: 0, read: 1, triage: 1, write: 2, maintain: 2, admin: 3 };

/** Read the settings that a reusable workflow passes to its script as environment variables.
 * @param env (object): the process environment.
 * @return (object): the settings, with defaults for the values that are not set.
 */
const settings = (env = process.env) => ({
  discordUrl: env.DISCORD_URL || DEFAULT_DISCORD_URL,
  gateStart: new Date(env.GATE_START || "2026-12-08T00:00:00Z"),
  maxOpenNew: parseInt(env.MAX_OPEN_PRS_NEW || "2", 10),
  maxOpen: parseInt(env.MAX_OPEN_PRS || "10", 10),
  maxAssignedNew: parseInt(env.MAX_ASSIGNED_ISSUES_NEW || "2", 10),
  maxAssigned: parseInt(env.MAX_ASSIGNED_ISSUES || "10", 10),
  claimDays: parseInt(env.CLAIM_DAYS || "7", 10),
  maintainerPermission: env.MAINTAINER_PERMISSION || "write",
});

/** Make the line that every comment which closes an issue or a PR ends with.
 * @param discordUrl (string): the Discord invite link.
 * @return (string): the line.
 */
const mistakeLine = (discordUrl) =>
  `If you think we closed this by mistake, tell us in #pr-discussion on Discord (${discordUrl}).`;

/** Make the welcome text for the first PR or the first issue of an author in a repository.
 * @param kind (string): "pull request" or "issue".
 * @param login (string): the author.
 * @param repo (string): the repository name.
 * @param discordUrl (string): the Discord invite link.
 * @return (string): the welcome text.
 */
const welcomeText = (kind, login, repo, discordUrl) =>
  `Thank you for your first ${kind} in \`${repo}\`, @${login}! ` +
  `Join us on Discord (${discordUrl}). We run hackathons there, and we discuss issues and PRs in #pr-discussion.`;

/** Tell whether a label list has a label.
 * @param labels (object[]|string[]): labels from the GitHub API.
 * @param name (string): the label name.
 * @return (boolean): true when the label is present.
 */
const hasLabel = (labels, name) => (labels || []).some((l) => (l.name || l) === name);

/** Read the roster from .github/vouched.json on the default branch of the repository.
 * @param github (object): the Octokit client.
 * @param context (object): the Actions context.
 * @param core (object): the Actions core module.
 * @return (Promise<object>): `maintainers` and `trusted`, lowercase logins; a missing list or file gives an empty list.
 */
const loadRoster = async (github, context, core) => {
  const { owner, repo } = context.repo;
  const list = (v) => (Array.isArray(v) ? v.filter((l) => typeof l === "string").map((l) => l.toLowerCase()) : []);
  try {
    const got = await github.rest.repos.getContent({
      owner,
      repo,
      path: ".github/vouched.json",
      ref: context.payload.repository?.default_branch,
    });
    const roster = JSON.parse(Buffer.from(got.data.content, "base64").toString("utf8"));
    return { maintainers: list(roster.maintainers), trusted: list(roster.trusted) };
  } catch (e) {
    core.info(`No usable .github/vouched.json (${e.status || e.message}); only repository permission counts.`);
    return { maintainers: [], trusted: [] };
  }
};

/** Tell whether a person is on the trusted list. Trusted people are not maintainers.
 * @param roster (object): the result of `loadRoster`.
 * @param login (string): the GitHub login.
 * @return (boolean): true for a trusted contributor.
 */
const isTrusted = (roster, login) => !!login && roster.trusted.includes(login.toLowerCase());

/** Make a function that tells whether a person is a maintainer: on the roster, or with at least the given permission.
 * @param github (object): the Octokit client.
 * @param context (object): the Actions context.
 * @param roster (object): the result of `loadRoster`; only its `maintainers` list counts.
 * @param minimum (string): the lowest repository permission that counts, "write" or "admin".
 * @return (function): an async function of a login that returns true for a maintainer.
 */
const maintainerCheck = (github, context, roster, minimum) => {
  const { owner, repo } = context.repo;
  const cache = new Map();
  const need = PERMISSION_RANK[minimum] ?? PERMISSION_RANK.write;
  return async (login) => {
    if (!login) return false;
    if (roster.maintainers.includes(login.toLowerCase())) return true;
    if (!cache.has(login)) {
      const permission = await github.rest.repos
        .getCollaboratorPermissionLevel({ owner, repo, username: login })
        .then(
          (r) => r.data.permission,
          () => "none",
        );
      cache.set(login, (PERMISSION_RANK[permission] ?? 0) >= need);
    }
    return cache.get(login);
  };
};

/** Tell whether an author opened no other item of this kind in the repository.
 * @param github (object): the Octokit client.
 * @param context (object): the Actions context.
 * @param kind (string): "pr" or "issue".
 * @param login (string): the author.
 * @param number (number): the item that is being opened, which is not counted.
 * @return (Promise<boolean>): true when this is the first item of the author.
 */
const isFirst = async (github, context, kind, login, number) => {
  const { owner, repo } = context.repo;
  const found = await github.rest.search.issuesAndPullRequests({
    q: `repo:${owner}/${repo} is:${kind} author:${login}`,
    per_page: 5,
  });
  return !found.data.items.some((item) => item.number !== number);
};

/** Tell whether an author has a merged PR in the repository.
 * @param github (object): the Octokit client.
 * @param context (object): the Actions context.
 * @param login (string): the author.
 * @return (Promise<boolean>): true after the first merged PR of the author.
 */
const hasMergedPr = async (github, context, login) => {
  const { owner, repo } = context.repo;
  const found = await github.rest.search.issuesAndPullRequests({
    q: `repo:${owner}/${repo} is:pr is:merged author:${login}`,
    per_page: 1,
  });
  return found.data.total_count > 0;
};

/** Tell whether a person gets the full limits: trusted, or with a merged PR in the repository.
 * @param github (object): the Octokit client.
 * @param context (object): the Actions context.
 * @param roster (object): the result of `loadRoster`.
 * @param login (string): the person.
 * @return (Promise<boolean>): true for the full limits.
 */
const fullLimits = async (github, context, roster, login) => isTrusted(roster, login) || (await hasMergedPr(github, context, login));

/** Add the trusted-contributor label to an item of a trusted author, so maintainers see it first.
 * @param github (object): the Octokit client.
 * @param context (object): the Actions context.
 * @param roster (object): the result of `loadRoster`.
 * @param item (object): the issue or PR, with `number`, `user` and `labels`.
 * @return (Promise<boolean>): true when the label was added.
 */
const labelTrusted = async (github, context, roster, item) => {
  if (!isTrusted(roster, item.user?.login) || hasLabel(item.labels, TRUSTED)) return false;
  const { owner, repo } = context.repo;
  await github.rest.issues
    .createLabel({ owner, repo, name: TRUSTED, color: "5319E7", description: "Opened by a trusted contributor. Maintainers look at it first." })
    .catch(() => {});
  await github.rest.issues.addLabels({ owner, repo, issue_number: item.number, labels: [TRUSTED] });
  return true;
};

/** Post a comment unless the same text is already the last comment from this workflow on the item.
 * @param github (object): the Octokit client.
 * @param context (object): the Actions context.
 * @param number (number): the issue or PR number.
 * @param body (string): the comment text.
 * @return (Promise<boolean>): true when a comment was posted.
 */
const commentOnce = async (github, context, number, body) => {
  const { owner, repo } = context.repo;
  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: number,
    per_page: 100,
  });
  const last = comments.filter((c) => c.user?.type === "Bot").pop();
  if (last && last.body === body) return false;
  await github.rest.issues.createComment({ owner, repo, issue_number: number, body });
  return true;
};

module.exports = {
  APPROVED,
  TRUSTED,
  LATER,
  OVERRIDE,
  commentOnce,
  hasLabel,
  fullLimits,
  hasMergedPr,
  isFirst,
  isTrusted,
  labelTrusted,
  loadRoster,
  maintainerCheck,
  mistakeLine,
  settings,
  welcomeText,
};
