const assert = require("node:assert/strict");
const { readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");

const DIR = join(__dirname, "../workflows");
const files = readdirSync(DIR).filter((f) => f.endsWith(".yml"));
const read = (f) => readFileSync(join(DIR, f), "utf8");
const reusable = files.filter((f) => read(f).includes("workflow_call:"));
const caller = readFileSync(join(__dirname, "../../workflow-templates/contributors.yml"), "utf8");

test("every reusable workflow is listed in the caller template", () => {
  assert.equal(reusable.length, 8);
  for (const f of reusable) assert.match(caller, new RegExp(`hydra-db/\\.github/\\.github/workflows/${f}@main`), f);
});

test("every third-party action is pinned to a full commit SHA", () => {
  for (const f of [...files.map(read), caller]) {
    for (const [, ref] of f.matchAll(/uses:\s*([^\s#]+)/g)) {
      if (ref.startsWith("hydra-db/.github/")) continue;
      assert.match(ref, /@[0-9a-f]{40}$/, ref);
    }
  }
});

test("reusable workflows grant no default permissions and set them per job", () => {
  for (const f of reusable) {
    const text = read(f);
    assert.match(text, /^permissions: \{\}$/m, f);
    const jobs = text.split(/^jobs:$/m)[1].split(/^  [\w-]+:$/m).slice(1);
    for (const job of jobs) assert.match(job, /^    permissions:$/m, f);
  }
});

test("no gate workflow checks out or runs code from the PR", () => {
  for (const f of reusable) {
    const text = read(f);
    assert.doesNotMatch(text, /pull_request\.head|head_ref|refs\/pull/, f);
    for (const step of text.split("- uses: actions/checkout@").slice(1)) {
      assert.match(step, /^\s+repository: hydra-db\/\.github$/m, f);
      assert.match(step, /persist-credentials: false/, f);
    }
    assert.doesNotMatch(text, /^\s+- run:.*\b(npm|node|yarn|pnpm|make|python)\b/m, f);
  }
});

test("the triage model step has a read-only token, no action with tools, and only the OpenRouter key", () => {
  const text = read("triage.yml");
  const analyze = text.split("  apply:")[0];
  assert.doesNotMatch(analyze, /^      [a-z-]+: write$/m);
  assert.doesNotMatch(text, /claude-code-action|ANTHROPIC_API_KEY/);
  assert.match(analyze, /- id: model\n\s+if: steps\.key\.outputs\.present == 'true' && steps\.collect\.outputs\.skip == 'false'/);
  assert.match(analyze, /scripts\/triage-model\.cjs`\)\(\{ core \}\)/);
  assert.match(analyze, /OPENROUTER_API_KEY: \$\{\{ secrets\.OPENROUTER_API_KEY \}\}/);
  assert.match(analyze, /TRIAGE_MODEL: \$\{\{ vars\.TRIAGE_MODEL \}\}/);
  assert.match(analyze, /result: \$\{\{ steps\.model\.outputs\.answer \}\}/);
  assert.doesNotMatch(analyze, /SLACK_OSS_WEBHOOK_URL: \$\{\{ secrets/);
  assert.doesNotMatch(text.split("  apply:")[1], /OPENROUTER_API_KEY/);
  assert.match(text, /hot-path-areas:\n(?:.*\n)*? {8}default: ""/);
});

test("every closing message in the stale workflow has the Discord line", () => {
  const text = read("stale.yml");
  for (const key of ["close-issue-message", "close-pr-message"]) {
    const blocks = text.split(`${key}: >`).slice(1);
    assert.ok(blocks.length > 0, key);
    for (const block of blocks.map((b) => b.split(/\n {10}\S/)[0])) {
      assert.match(block, /If you think we closed this by mistake, tell us in #pr-discussion on Discord \(\$\{\{ inputs\.discord-url \}\}\)\./, key);
    }
  }
});

test("stale never closes approved-for-pr, later, needs-design, pinned or security items", () => {
  const text = read("stale.yml");
  assert.match(text, /exempt-issue-labels: approved-for-pr,has-open-pr,later,needs-design,pinned,security/);
  assert.equal(text.match(/exempt-pr-labels: later,needs-design,pinned,security(,waiting-on-author)?\n/g)?.length, 2);
  assert.equal(text.match(/exempt-pr-labels:/g).length, 2);
  assert.match(text, /only-issue-labels: waiting-on-author\n\s+only-pr-labels: waiting-on-author\n/);
  // The label pass skips the same issue labels, so it never marks an issue that stale exempts.
  const exempt = text.match(/exempt-issue-labels: (.+)\n/)[1].split(",");
  assert.deepEqual([...require("./stale-labels.cjs").EXEMPT, "approved-for-pr"].sort(), exempt.sort());
});

test("the needs-rebase job closes only needs-rebase PRs and never issues", () => {
  const job = read("stale.yml").split("  stale-rebase:")[1].split("\n  lock:")[0];
  assert.match(job, /only-pr-labels: needs-rebase\n/);
  // Its own marker, so the waiting-on-author job's stale label never starts its close timer,
  // and waiting-on-author PRs follow only that job.
  assert.match(job, /stale-pr-label: stale-rebase\n/);
  assert.match(job, /exempt-pr-labels: [\w,-]*waiting-on-author/);
  assert.match(job, /days-before-issue-stale: -1\n/);
  assert.match(job, /days-before-issue-close: -1\n/);
  assert.doesNotMatch(job, /only-issue-labels|any-of/);
});

test("metrics is off unless the caller turns it on", () => {
  assert.match(read("metrics.yml"), /enabled:\n(?:.*\n)*? {8}default: false/);
  assert.match(read("metrics.yml"), /^    if: inputs\.enabled$/m);
  assert.match(caller, /metrics\.yml@main\n\s+with:\n\s+enabled: false/);
});
