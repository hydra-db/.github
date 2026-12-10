# hydra-db/.github

Shared contribution files and reusable GitHub Actions workflows for the public
repositories of the hydra-db organization.

## For humans

### What is here

| Path | What it does |
|------|--------------|
| `.github/workflows/pr-gate.yml` | Closes a PR from a non-maintainer that does not link an approved issue of its author or assignee. Checks the AI assistance section. Applies the open PR limit (2 before the first merged PR, 10 after). Welcomes a first PR. Keeps one gate comment and updates it. Sets `waiting-on-review` when a PR is opened, pushed to, made ready, or a review is requested again. |
| `.github/workflows/issue-welcome.yml` | Welcomes the first issue of an author, with the Discord link. |
| `.github/workflows/approve-issue.yml` | `/approved` from a maintainer adds `approved-for-pr`. |
| `.github/workflows/self-assign.yml` | `/take` assigns the commenter to an approved issue with no assignee. Limit: 2 assigned open issues before the first merged PR, 10 after. |
| `.github/workflows/stale.yml` | Runs each hour. Sets `waiting-on-author` (an issue where a maintainer replied last, or a PR with a change request on its head commit), `waiting-on-review`, and `needs-rebase` (with one comment) when a PR has merge conflicts. Closes `waiting-on-author` items (issues after 14 + 7 days, PRs after 5 + 2 days) and `needs-rebase` PRs with no activity (after 7 + 7 days, marked `stale-rebase`; a PR that is also `waiting-on-author` follows the `waiting-on-author` rule). Skips `later`, `needs-design`, `pinned` and `security`, `approved-for-pr` issues, and PRs by maintainers. Removes a `/take` assignment after 7 days with no open PR that links the issue. Locks closed issues and PRs after 30 days with no activity. |
| `.github/workflows/metrics.yml` | Once a month, when the caller sets `enabled: true`: an issue labeled `metrics` with last month's time to first response, time to close, and the open backlog. Off by default. |
| `.github/workflows/triage.yml` | A model on OpenRouter (default `deepseek/deepseek-v4.1-flash`, a low-cost model) adds type and area labels (never a protected label such as `tests-ok` or `size-ok`, and only the caller's `allowed-labels` when set), links related issues, closes clear duplicates, clear spam and clear usage questions (with the Discord link), and notes a PR that does not match its issue. Skips when the `OPENROUTER_API_KEY` secret is not set. Set the `TRIAGE_MODEL` repository or organization variable to use a different model. Possible security problems (every repository): adds `security`, posts a note that asks for private reporting, never closes, and posts one Slack message that starts with `<!channel>`. Only when the caller sets `hot-path-areas`: adds `hot-path` and tags `slack-mentions` in that same one message. |
| `.github/workflows/release-credits.yml` | On a published release: adds "Thanks to our contributors" to the release notes with each merged PR of a non-maintainer since the previous release, and marks first contributions. A rerun replaces the section. Posts the same list to Discord once when `DISCORD_RELEASE_WEBHOOK_URL` is set. |
| `workflow-templates/contributors.yml` | The caller that each repository copies. It calls all the workflows above. |
| `ISSUE_TEMPLATE/`, `PULL_REQUEST_TEMPLATE.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md` | Organization defaults. GitHub uses them only in a repository that does not have its own file of the same type. |

A maintainer is a person with write access to the repository, or a person in
the `maintainers` list of the repository's `.github/vouched.json`.

The `trusted` list in the same file (a missing list is empty) gives a person
the full limits (10 open PRs, 10 assigned issues) before a first merged PR, and
the `trusted-contributor` label on new issues and PRs. Triage never closes
their items as spam. A trusted person is not a maintainer: no `/approved` and
no gate override.

```json
{ "maintainers": ["login-a"], "trusted": ["login-b"] }
```

Each comment that closes an issue or a PR ends with: "If you think we closed
this by mistake, tell us in #pr-discussion on Discord (https://discord.gg/HcBKJHXmnu)."

### What a repository needs

1. Copy `workflow-templates/contributors.yml` to `.github/workflows/contributors.yml`.
   It is the only caller. Each job in it calls one reusable workflow.
2. Remove the old per-repository copies: `pr-gate.yml`, `pr-limit.yml`,
   `approve-issue.yml` and `self-assign.yml`.
3. If the repository has its own PR template, make sure that it has a
   `## AI assistance` section and a `Closes #` line.
4. Optional: add `.github/vouched.json` with a `maintainers` list.
5. In a repository that had a gate before, set `gate-start` on the `pr-gate`
   job to the date that the old gate started, so older PRs stay exempt.

An organization admin must:

- allow `pull_request_target` in the organization Actions event policy,
- add the `OPENROUTER_API_KEY` organization secret for triage,
- add the `SLACK_OSS_WEBHOOK_URL` organization secret (a Slack incoming webhook)
  for the security and hot path messages,
- optional: add the `DISCORD_RELEASE_WEBHOOK_URL` secret (a Discord webhook)
  for the release credits message,
- turn on private vulnerability reporting for the public repositories, so that
  the **Report a vulnerability** button works.

Each workflow skips the step cleanly when its secret is not set.

### Security message

This is on in every repository. When triage finds that a new issue or PR may be
about a security problem (a credential leak, an auth bypass, an injection,
remote code execution, data exposure, a vulnerable dependency), it adds the
`security` label, posts a short note that asks for private reporting, and
posts one Slack message that starts with `<!channel>`. The bot never closes
such an item and never repeats the details in its comment. An item that
already has the `security` label never gets a second message.

The organization `ISSUE_TEMPLATE/config.yml` cannot link to the advisories page
of each repository, so its "Report a vulnerability" link opens SECURITY.md. A
repository with its own `config.yml` can link to
`https://github.com/hydra-db/<repository>/security/advisories/new`.

### Hot path message

Only `hydra-db/hydradb` turns this on. Its caller sets `hot-path-areas` on the
`issue-triage` and `pr-triage` jobs to the list of its hot path areas. All
other repositories leave the input empty, and then triage never adds
`hot-path` and never posts to Slack.

When triage marks a new issue or PR as hot path, it adds the `hot-path` label
and posts one message: the repository, a link, the title, a short summary, and
a request to the people in `slack-mentions` to take a look. If the item is
also a security item, the one message has `<!channel>` and the tags. An item that
already has the `hot-path` label never gets a second message. The webhook URL
is never written to the log.

### Settings

Each reusable workflow takes `with:` inputs. Every input has a default.

| Input | Default | Workflows |
|-------|---------|-----------|
| `discord-url` | `https://discord.gg/HcBKJHXmnu` | pr-gate, issue-welcome, stale, triage |
| `gate-start` | `2026-12-08T00:00:00Z` | pr-gate |
| `max-open-prs-new` / `max-open-prs` | `2` / `10` | pr-gate |
| `maintainer-permission` | `write` | all |
| `max-assigned-issues-new` / `max-assigned-issues` | `2` / `10` | self-assign |
| `claim-days` | `7` | self-assign, stale |
| `lock-days` | `30` | stale |
| `enabled` | `false` | metrics |
| `hot-path-areas` | empty (off) | triage; only hydra-db/hydradb sets it |
| `slack-mentions` | `U0AQKN83T5K U0AGD80CPMK U0BLVS03JCW` | triage; the one place for the Slack user IDs |
| `allowed-labels` | empty (every label that is not protected) | triage; comma or newline separated |
| `days-before-issue-stale` / `days-before-issue-close` | `14` / `7` | stale |
| `days-before-pr-stale` / `days-before-pr-close` | `5` / `2` | stale |
| `days-before-rebase-stale` / `days-before-rebase-close` | `7` / `7` | stale |
| `tools-ref` | `main` | all; use the same ref as in the `uses:` line |

## For agents

- Scripts are in `.github/scripts/*.cjs`. Each reusable workflow checks out
  only this repository at `tools-ref` and runs a script with
  `actions/github-script`. No workflow checks out or runs PR code.
- Run the tests with `node --test .github/scripts/*.test.cjs`. CI runs them on
  each pull request.
- `workflows.test.cjs` checks that third-party actions are pinned to full SHAs,
  that each job sets its own `permissions:`, and that checkouts load only this
  repository.
- The triage `analyze` job has a read-only token. `triage-collect.cjs` writes
  the item, the labels and up to 400 other issues to a file.
  `triage-model.cjs` sends that file to OpenRouter with no tools, a strict
  JSON schema, temperature 0 and only zero-data-retention providers, and
  tries once more on bad output. The `apply` job validates the JSON answer
  against fixed rules before it writes.
