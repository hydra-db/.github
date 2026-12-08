const { loadRoster, maintainerCheck, settings } = require("./common.cjs");

const START = "<!-- hydra-db-release-credits -->";
const END = "<!-- /hydra-db-release-credits -->";
const SENT = "<!-- hydra-db-release-credits-discord-sent -->";
const DISCORD_LIMIT = 1900;

/** Find the release published before this one.
 * @param releases (object[]): releases from the GitHub API.
 * @param current (object): the release of the event.
 * @return (object|null): the previous published release, or null for the first release.
 */
const previousRelease = (releases, current) =>
  releases
    .filter((r) => !r.draft && r.id !== current.id && r.published_at && r.published_at < current.published_at)
    .sort((a, b) => (a.published_at < b.published_at ? 1 : -1))[0] || null;

/** Make the credits section from the contributor PRs. Each author is marked as a first-time contributor on one PR only.
 * @param prs (object[]): `number`, `title`, `url`, `login` and `first` (boolean) of each PR, oldest merge first.
 * @param sent (boolean): the Discord message was already sent; the marker is kept in the section.
 * @return (string): the section with its markers, or an empty string when there are no PRs.
 */
const creditsSection = (prs, sent) => {
  if (!prs.length) return "";
  const lines = prs.map(
    (p) => `- @${p.login}: ${p.title.replace(/\s+/g, " ").trim()} ([PR ${p.number}](${p.url}))${p.first ? ", first contribution" : ""}`,
  );
  return [START, "## Thanks to our contributors", "", ...lines, ...(sent ? [SENT] : []), END].join("\n");
};

/** Put the credits section into a release body, in place of an earlier one, or at the end.
 * @param body (string|null): the release body.
 * @param section (string): the section; empty removes an earlier one.
 * @return (string): the new body.
 */
const withCredits = (body, section) => {
  const text = body || "";
  const start = text.indexOf(START);
  const end = text.indexOf(END);
  const base = start >= 0 && end > start ? (text.slice(0, start) + text.slice(end + END.length)).trimEnd() : text.trimEnd();
  if (!section) return base;
  return base ? `${base}\n\n${section}` : section;
};

/** Make the Discord message for the credits, cut to fit the Discord limit.
 * @param release (object): `name`, `tag_name` and `html_url`.
 * @param repo (string): owner/name.
 * @param prs (object[]): the contributor PRs.
 * @return (object): the webhook payload, with mentions turned off.
 */
const discordMessage = (release, repo, prs) => {
  const head = `Thanks to the contributors of ${repo} ${release.name || release.tag_name}: ${release.html_url}`;
  const lines = prs.map((p) => `- ${p.login}: ${p.title.replace(/\s+/g, " ").trim()} (PR ${p.number})${p.first ? ", first contribution" : ""}`);
  let text = head;
  let shown = 0;
  for (const line of lines) {
    if (text.length + line.length + 40 > DISCORD_LIMIT) break;
    text += `\n${line}`;
    shown += 1;
  }
  if (shown < lines.length) text += `\n...and ${lines.length - shown} more in the release notes.`;
  return { content: text, allowed_mentions: { parse: [] } };
};

/** Post to the Discord webhook in DISCORD_RELEASE_WEBHOOK_URL. The URL is never logged.
 * @param payload (object): the webhook payload.
 * @param core (object): the Actions core module.
 * @return (Promise<boolean>): true when Discord accepted the message.
 */
const postDiscord = async (payload, core) => {
  const url = process.env.DISCORD_RELEASE_WEBHOOK_URL;
  if (!url) {
    core.info("DISCORD_RELEASE_WEBHOOK_URL is not set. Discord message skipped.");
    return false;
  }
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    if (!res.ok) core.warning(`Discord webhook answered HTTP ${res.status}.`);
    return res.ok;
  } catch {
    core.warning("Discord webhook request failed.");
    return false;
  }
};

/** Add the contributor credits to a published release, and post them to Discord once.
 * @param api (object): the github, context and core objects of actions/github-script.
 * @return (Promise<void>): nothing.
 */
const run = async ({ github, context, core }) => {
  const s = settings();
  const { owner, repo } = context.repo;
  const { data: release } = await github.rest.repos.getRelease({ owner, repo, release_id: context.payload.release.id });
  if (release.draft) return core.info("Draft release, no credits.");
  const releases = await github.paginate(github.rest.repos.listReleases, { owner, repo, per_page: 100 });
  const previous = previousRelease(releases, release);
  const range = previous ? `${previous.published_at}..${release.published_at}` : `<=${release.published_at}`;
  core.info(`Credits for ${release.tag_name}, merged ${range} (previous: ${previous ? previous.tag_name : "none"}).`);

  const merged = await github.paginate(github.rest.search.issuesAndPullRequests, {
    q: `repo:${owner}/${repo} is:pr is:merged merged:${range}`,
    per_page: 100,
  });
  const isMaintainer = maintainerCheck(github, context, await loadRoster(github, context, core), s.maintainerPermission);
  const prs = [];
  for (const item of merged.sort((a, b) => (a.closed_at < b.closed_at ? -1 : 1))) {
    const login = item.user?.login;
    if (!login || item.user.type === "Bot" || login.endsWith("[bot]")) continue;
    if (await isMaintainer(login)) continue;
    prs.push({ number: item.number, title: item.title, url: item.html_url, login, closedAt: item.closed_at, first: false });
  }
  const seen = new Set();
  for (const p of prs) {
    if (seen.has(p.login)) continue;
    seen.add(p.login);
    const before = previous ? previous.published_at : p.closedAt;
    const earlier = await github.rest.search.issuesAndPullRequests({
      q: `repo:${owner}/${repo} is:pr is:merged author:${p.login} merged:<${before}`,
      per_page: 1,
    });
    p.first = earlier.data.total_count === 0;
  }

  let sent = (release.body || "").includes(SENT);
  if (prs.length && !sent) sent = await postDiscord(discordMessage(release, `${owner}/${repo}`, prs), core);
  const body = withCredits(release.body, creditsSection(prs, sent));
  if (body !== (release.body || "")) await github.rest.repos.updateRelease({ owner, repo, release_id: release.id, body });
  core.info(`${prs.length} contributor PRs credited. Discord ${sent ? "sent" : "not sent"}.`);
};

module.exports = run;
module.exports.creditsSection = creditsSection;
module.exports.discordMessage = discordMessage;
module.exports.previousRelease = previousRelease;
module.exports.withCredits = withCredits;
