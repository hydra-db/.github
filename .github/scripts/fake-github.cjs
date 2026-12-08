/** Make a fake actions/github-script environment that records every write.
 * @param options (object): `roster` (maintainer logins), `trusted` (trusted logins, left out of vouched.json when not given), `perms` (login to permission), `issues` (number to issue or PR data),
 *   `search` (function of the query string that returns items), `comments` (number to existing comments),
 *   `labels` (repository labels), `graphql` (function of the query and variables), `payload` (the event payload),
 *   `env` (environment values for the run).
 * @return (object): `github`, `context`, `core` and `seen`, the record of writes and outputs.
 */
const fake = ({
  roster = [],
  trusted,
  perms = {},
  issues = {},
  search = () => [],
  comments = {},
  labels = [],
  graphql = async () => ({}),
  payload = {},
  issueError,
} = {}) => {
  const seen = { comments: [], closed: [], labels: [], removed: [], assigned: [], unassigned: [], reactions: [], created: [], updates: [], outputs: {}, failed: [], logs: [], edited: [] };
  const list = (r) => (Array.isArray(r.data) ? r.data : r.data.items);
  const paginate = async (method, params) => list(await method(params));
  paginate.iterator = async function* (method, params) {
    yield { data: list(await method(params)) };
  };
  const notFound = () => Object.assign(new Error("Not Found"), { status: 404 });
  const github = {
    paginate,
    graphql,
    rest: {
      repos: {
        getContent: async () => {
          if (roster === null) throw notFound();
          return { data: { content: Buffer.from(JSON.stringify(trusted ? { maintainers: roster, trusted } : { maintainers: roster })).toString("base64") } };
        },
        getCollaboratorPermissionLevel: async ({ username }) => {
          if (!perms[username]) throw notFound();
          return { data: { permission: perms[username] } };
        },
      },
      search: {
        issuesAndPullRequests: async ({ q }) => {
          const items = search(q);
          return { data: { total_count: items.length, items } };
        },
      },
      issues: {
        get: async ({ issue_number }) => {
          if (issueError) throw Object.assign(new Error(`HTTP ${issueError}`), { status: issueError });
          if (!issues[issue_number]) throw notFound();
          return { data: { number: issue_number, labels: [], assignees: [], state: "open", ...issues[issue_number] } };
        },
        listComments: async ({ issue_number }) => ({ data: [...(comments[issue_number] || [])] }),
        createComment: async ({ issue_number, body }) => {
          seen.comments.push({ number: issue_number, body });
          (comments[issue_number] ||= []).push({ id: 1000 + seen.comments.length, user: { type: "Bot" }, body });
        },
        updateComment: async ({ comment_id, body }) => {
          seen.edited.push({ id: comment_id, body });
          for (const list of Object.values(comments)) for (const c of list) if (c.id === comment_id) c.body = body;
        },
        addLabels: async ({ issue_number, labels: added }) => seen.labels.push({ number: issue_number, labels: added }),
        removeLabel: async ({ issue_number, name }) => seen.removed.push({ number: issue_number, name }),
        update: async (args) => {
          seen.updates.push(args);
          if (args.state === "closed") seen.closed.push(args.issue_number);
        },
        getLabel: async ({ name }) => {
          if (!labels.some((l) => l.name === name)) throw notFound();
          return { data: { name } };
        },
        createLabel: async ({ name }) => {
          if (labels.some((l) => l.name === name)) throw Object.assign(new Error("exists"), { status: 422 });
          seen.created.push(name);
        },
        listLabelsForRepo: async () => ({ data: labels }),
        listForRepo: async ({ assignee }) => ({
          data: Object.entries(issues)
            .map(([n, i]) => ({ number: Number(n), assignees: [], ...i }))
            .filter((i) => !assignee || i.assignees.some((a) => a.login === assignee)),
        }),
        removeAssignees: async ({ issue_number, assignees }) => seen.unassigned.push({ number: issue_number, assignees }),
        addAssignees: async ({ issue_number, assignees }) => {
          seen.assigned.push({ number: issue_number, assignees });
          issues[issue_number].assignees = [...(issues[issue_number].assignees || []), ...assignees.map((login) => ({ login }))];
        },
      },
      pulls: {
        update: async ({ pull_number, state }) => {
          if (state === "closed") seen.closed.push(pull_number);
        },
        listFiles: async () => ({ data: [] }),
      },
      reactions: { createForIssueComment: async ({ content }) => seen.reactions.push(content) },
    },
  };
  const context = {
    repo: { owner: "hydra-db", repo: "sandbox" },
    payload: { repository: { default_branch: "main" }, ...payload },
  };
  const core = {
    info: (m) => seen.logs.push(m),
    notice: (m) => seen.logs.push(m),
    warning: (m) => seen.logs.push(m),
    setOutput: (k, v) => (seen.outputs[k] = v),
    setFailed: (m) => seen.failed.push(m),
  };
  return { github, context, core, seen, comments, issues };
};

/** Run a script with some environment values set, and restore them after.
 * @param env (object): the values to set.
 * @param fn (function): an async function to run.
 * @return (Promise<unknown>): what `fn` returns.
 */
const withEnv = async (env, fn) => {
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
};

module.exports = { fake, withEnv };
