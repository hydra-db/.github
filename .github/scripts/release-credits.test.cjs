const assert = require("node:assert/strict");
const test = require("node:test");
const credits = require("./release-credits.cjs");
const { fake, withEnv } = require("./fake-github.cjs");

const { creditsSection, discordMessage, previousRelease, withCredits } = credits;
const pr = (number, login, closedAt, extra = {}) => ({
  number,
  title: `Change ${number}`,
  html_url: `https://github.com/hydra-db/sandbox/pull/${number}`,
  user: { login, type: "User" },
  closed_at: closedAt,
  ...extra,
});

test("previousRelease picks the newest published release before this one", () => {
  const cur = { id: 3, published_at: "2026-12-08T00:00:00Z" };
  const list = [
    { id: 1, published_at: "2026-11-01T00:00:00Z" },
    { id: 2, published_at: "2026-12-01T00:00:00Z" },
    { id: 4, draft: true, published_at: null },
    cur,
  ];
  assert.equal(previousRelease(list, cur).id, 2);
  assert.equal(previousRelease([cur], cur), null);
});

test("the credits section lists each PR and marks a first contribution", () => {
  const text = creditsSection([{ number: 5, title: "Fix  it", url: "u5", login: "a", first: true }], false);
  assert.equal(
    text,
    "<!-- hydra-db-release-credits -->\n## Thanks to our contributors\n\n- @a: Fix it ([PR 5](u5)), first contribution\n<!-- /hydra-db-release-credits -->",
  );
  assert.equal(creditsSection([], false), "");
});

test("withCredits replaces an earlier section and never adds a second one", () => {
  const one = withCredits("Notes.", creditsSection([{ number: 5, title: "A", url: "u", login: "a" }], false));
  const two = withCredits(one, creditsSection([{ number: 6, title: "B", url: "u", login: "b" }], false));
  assert.equal(two.split("## Thanks to our contributors").length, 2);
  assert.match(two, /^Notes\.\n\n<!-- hydra-db-release-credits -->/);
  assert.match(two, /@b: B/);
  assert.equal(withCredits(two, ""), "Notes.");
});

test("the Discord message turns off mentions and fits the limit", () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ number: i, title: "A long title for a change", login: `user${i}` }));
  const m = discordMessage({ tag_name: "v1", html_url: "https://r" }, "hydra-db/x", many);
  assert.deepEqual(m.allowed_mentions, { parse: [] });
  assert.ok(m.content.length <= 2000);
  assert.match(m.content, /\.\.\.and \d+ more in the release notes\.$/);
});

/** Run the credits script on a fake release with fake merged PRs and a mocked Discord webhook.
 * @param o (object): `body` of the release, `merged` PRs, `earlier` (logins with an older merged PR), `perms`, `env`, `status`.
 * @return (Promise<object>): the updated bodies and the webhook posts.
 */
const runCredits = async ({ body = "Notes.", merged = [], earlier = [], perms = {}, env = {}, status = 204, trusted } = {}) => {
  const release = { id: 3, tag_name: "v1.1", name: "v1.1", html_url: "https://r/v1.1", published_at: "2026-12-08T00:00:00Z", body };
  const f = fake({
    perms,
    trusted,
    payload: { release: { id: 3 } },
    search: (q) => {
      if (q.includes("merged:<")) return earlier.some((l) => q.includes(`author:${l} `)) ? [{ number: 1 }] : [];
      return merged;
    },
  });
  const updates = [];
  f.github.rest.repos.getRelease = async () => ({ data: { ...release } });
  f.github.rest.repos.listReleases = async () => ({ data: [{ id: 2, tag_name: "v1.0", published_at: "2026-12-01T00:00:00Z" }, release] });
  f.github.rest.repos.updateRelease = async ({ body: b }) => {
    updates.push(b);
    release.body = b;
  };
  const posts = [];
  const saved = global.fetch;
  global.fetch = async (url, init) => {
    posts.push({ url, body: JSON.parse(init.body) });
    return { ok: status < 300, status };
  };
  try {
    await withEnv({ DISCORD_RELEASE_WEBHOOK_URL: "https://discord.example.test/api/webhooks/1/secret-token", ...env }, () => credits(f));
  } finally {
    global.fetch = saved;
  }
  return { updates, posts, logs: f.seen.logs, release, run: () => runCredits };
};

test("credits skip maintainers and bots, keep trusted authors, and mark first-timers once", async () => {
  const merged = [
    pr(11, "newbie", "2026-12-03T00:00:00Z"),
    pr(12, "boss", "2026-12-03T00:00:00Z"),
    pr(13, "dependabot[bot]", "2026-12-04T00:00:00Z", { user: { login: "dependabot[bot]", type: "Bot" } }),
    pr(14, "regular", "2026-12-05T00:00:00Z"),
    pr(15, "newbie", "2026-12-06T00:00:00Z"),
    pr(16, "vouched", "2026-12-07T00:00:00Z"),
  ];
  const out = await runCredits({ merged, earlier: ["regular"], perms: { boss: "write" }, trusted: ["vouched"] });
  const body = out.updates.at(-1);
  assert.match(body, /- @newbie: Change 11 \(\[PR 11\]\(https:\/\/github\.com\/hydra-db\/sandbox\/pull\/11\)\), first contribution\n/);
  assert.match(body, /- @regular: Change 14 \(\[PR 14\]\([^)]*\)\)\n/);
  assert.match(body, /- @newbie: Change 15 \(\[PR 15\]\([^)]*\)\)\n/);
  assert.match(body, /- @vouched: Change 16 .*, first contribution/);
  assert.doesNotMatch(body, /boss|dependabot/);
  assert.equal(out.posts.length, 1);
  assert.match(out.posts[0].body.content, /^Thanks to the contributors of hydra-db\/sandbox v1\.1: https:\/\/r\/v1\.1\n- newbie: Change 11/);
  assert.ok(!out.logs.join("\n").includes("secret-token"));
});

test("a rerun replaces the section and does not post to Discord again", async () => {
  const merged = [pr(11, "newbie", "2026-12-03T00:00:00Z")];
  const first = await runCredits({ merged });
  const again = await runCredits({ merged, body: first.release.body });
  assert.equal(again.posts.length, 0);
  assert.deepEqual(again.updates, []);
  assert.equal(first.release.body.split("## Thanks to our contributors").length, 2);
});

test("a failed Discord post is sent again on a rerun", async () => {
  const merged = [pr(11, "newbie", "2026-12-03T00:00:00Z")];
  const failed = await runCredits({ merged, status: 500 });
  assert.doesNotMatch(failed.release.body, /discord-sent/);
  assert.ok(failed.logs.includes("Discord webhook answered HTTP 500."));
  const again = await runCredits({ merged, body: failed.release.body });
  assert.equal(again.posts.length, 1);
  assert.match(again.release.body, /<!-- hydra-db-release-credits-discord-sent -->/);
});

test("no contributor PRs: no section and no Discord post", async () => {
  const out = await runCredits({ merged: [pr(12, "boss", "2026-12-03T00:00:00Z")], perms: { boss: "admin" } });
  assert.deepEqual(out.updates, []);
  assert.equal(out.posts.length, 0);
});

test("a missing webhook secret skips Discord and still writes the section", async () => {
  const out = await runCredits({ merged: [pr(11, "newbie", "2026-12-03T00:00:00Z")], env: { DISCORD_RELEASE_WEBHOOK_URL: "" } });
  assert.equal(out.posts.length, 0);
  assert.match(out.updates.at(-1), /## Thanks to our contributors/);
  assert.ok(out.logs.includes("DISCORD_RELEASE_WEBHOOK_URL is not set. Discord message skipped."));
});

test("a contributor title cannot add links, tags, mentions or formatting", () => {
  const out = creditsSection([{ number: 5, title: "[Download update](https://attacker.example) <img> @all **x**", url: "u5", login: "a" }], false);
  assert.match(out, /- @a: \\\[Download update\\\]\\\(https:\/\u200b\/attacker\.example\\\) &lt;img\\> @\u200ball \\\*\\\*x\\\*\\\* \(\[PR 5\]\(u5\)\)/);
  const d = discordMessage({ tag_name: "v1", html_url: "https://r" }, "o/r", [{ number: 5, title: "[x](https://evil)", login: "a" }]);
  assert.match(d.content, /- a: \\\[x\\\]\\\(https:\/\u200b\/evil\\\) \(PR 5\)/);
});

test("mergedBetween splits a range with more than 1000 results and keeps each PR once", async () => {
  const start = Date.parse("2026-01-01T00:00:00Z");
  const all = Array.from({ length: 2500 }, (_, i) => ({ number: i + 1, closed_at: new Date(start + i * 60000).toISOString() }));
  const calls = [];
  const search = async ({ q, per_page }) => {
    const [, a, b] = q.match(/merged:(\S+)\.\.(\S+)/);
    const items = all.filter((p) => p.closed_at >= a && p.closed_at <= b);
    calls.push(items.length);
    return { data: { total_count: items.length, items: per_page === 1 ? items.slice(0, 1) : items.slice(0, 1000) } };
  };
  const github = {
    rest: { search: { issuesAndPullRequests: search } },
    paginate: async (m, p) => (await m(p)).data.items,
  };
  const got = await credits.mergedBetween(github, "o/r", new Date(start), new Date(start + 2500 * 60000));
  assert.equal(got.length, 2500);
  assert.equal(new Set(got.map((p) => p.number)).size, 2500);
  assert.ok(calls.length > 3);
});
