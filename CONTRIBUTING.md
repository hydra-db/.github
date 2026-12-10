# Contributing to hydra-db projects

This guide applies to each public repository in the hydra-db organization that
does not have its own CONTRIBUTING.md. Read it before you open a pull request
(PR).

Talk to us on [Discord](https://discord.gg/HcBKJHXmnu). We run hackathons there,
and we discuss issues and PRs in `#pr-discussion`.

Ask questions in our [Discord server](https://discord.gg/HcBKJHXmnu). Issues
are for bug reports and feature requests. The bot closes an issue that is only
a usage question and points to Discord.

## The flow

We use an issue-first flow, so that we can agree on each change before you
write code.

```
open an issue  ->  maintainer comments /approved  ->  open a PR  ->  review and merge
   (anyone)          (label approved-for-pr)           (you)
```

1. Open an issue with the bug report or the feature request form. Search the
   open and closed issues first.
2. Wait until a maintainer approves the issue. The maintainer comments
   `/approved`, and the issue gets the `approved-for-pr` label.
3. Open a PR that links the issue with `Closes #123` in the description.

`/approved` means that we want the change now. An issue with the `later` or
`needs-design` label is valid, but we do not want a PR for it now. The stale
bot does not close these issues.

Only the issue author or an assignee of the issue can open the PR for it. To
work on an approved issue that has no assignee, comment `/take` on the issue.
The bot assigns it to you. `/take` works only on issues with the
`approved-for-pr` label.

- You can hold 2 assigned open issues until your first PR is merged in the
  repository. After that, the limit is 10.
- Open a PR that links the issue within 7 days of `/take`. If not, the bot
  removes your assignment, and the issue is free to `/take` again.

A maintainer is a person with write access to the repository, or a person in
the `maintainers` list of the repository's `.github/vouched.json`.

## Contributor ladder

| Level | How you get it | Open PRs | Assigned issues (`/take`) |
|-------|----------------|----------|---------------------------|
| New | Open your first issue or PR. | 2 | 2 |
| Contributor | Your first PR is merged in the repository. | 10 | 10 |
| Trusted | A maintainer adds you to the `trusted` list in `.github/vouched.json` with a PR. | 10 from the start | 10 from the start |
| Maintainer | Write access, or the `maintainers` list in `.github/vouched.json`. | No limit | No limit |

- Trusted contributors still need a linked approved issue for each PR. They
  cannot use `/approved` or override the gate.
- Issues and PRs from trusted contributors get the `trusted-contributor` label,
  so maintainers look at them first.
- Only maintainers can use `/approved` and reopen a closed PR to override the
  gate.

## Pull request rules

A bot checks each PR from a person who is not a maintainer.

- **Linked issue.** The PR must link an approved issue, and you must be its
  author or an assignee. If not, the bot closes the PR. Link the issue, then
  reopen the PR.
- **AI assistance.** Keep the "AI assistance" section of the PR template. Write
  the AI tools that you used, or "None". If the section is missing, the check
  fails. You are responsible for each line that you submit.
- **Open PR limit.** You can have 2 open PRs in a repository until your first
  PR is merged there. After that, the limit is 10. If you open more, the bot
  closes your newest PR. Draft PRs do not count until they are ready for
  review.
- Keep each PR small, and change only what the issue asks for.

Maintainers can reopen a PR that the bot closed. The PR then gets the
`gate-override` label, and the bot does not check it again.

If you think the bot closed something by mistake, tell us in `#pr-discussion`
on [Discord](https://discord.gg/HcBKJHXmnu).

## Stale issues and PRs

A bot runs each day.

- **Issues.** When a maintainer replied last and the author does not reply for
  14 days, the bot marks the issue `stale`. If there is still no reply after 7
  more days, the bot closes it. Approved issues that have an assignee with an
  open PR are not closed.
- **PRs.** When a reviewer requested changes and there is no new commit for 5
  days, the bot marks the PR `stale`. If there is still no push after 2 more
  days, the bot closes it.
- **PRs with merge conflicts.** When a PR has the `needs-rebase` label and no
  activity for 7 days, the bot marks it `stale-rebase`. If there is still no
  activity after 7 more days, the bot closes it. You can reopen it after you
  rebase it. A PR that also waits for a push after a change request follows the
  rule above instead.
- Items with the `later`, `needs-design`, `pinned` or `security` label are
  never closed. Issues with `approved-for-pr` and PRs by maintainers are
  never closed either.

Any reply or push removes the `stale` label.

The bot also keeps these labels up to date:

- `waiting-on-review`: a maintainer must review the PR. It is set when you open
  the PR, push to it, mark it ready, or request a review again.
- `waiting-on-author`: the author must reply or push. These items, and PRs
  with `needs-rebase`, can go stale.
- `needs-rebase`: the PR has merge conflicts. The bot adds one comment. Rebase
  or merge the base branch, then push. The label goes away when the conflicts
  are gone.

The bot locks a closed issue or PR after 30 days with no activity. To continue,
open a new issue with the issue forms and link the old one.

## Triage

A bot reads each new issue and PR. It adds type and area labels, and it links
issues that look related. It adds the `security` label to possible security
problems. It closes only clear duplicates and clear spam. For a
PR, it can post a short note when the change does not match the linked issue.

## Release credits

Each release lists the merged PRs of contributors since the previous release,
under "Thanks to our contributors". Your first merged PR is marked as your
first contribution.

## Security

Do not open a public issue for a vulnerability. Report it privately with
**Report a vulnerability** on the **Security** tab of the repository. Read
[SECURITY.md](SECURITY.md).

When triage finds that a new issue or PR may be about a security problem, the
bot adds the `security` label and posts a note that asks for private
reporting. It never closes such an item, and it tells the team at once.

## Code of conduct

Read the [code of conduct](CODE_OF_CONDUCT.md). It applies in each project
space.
