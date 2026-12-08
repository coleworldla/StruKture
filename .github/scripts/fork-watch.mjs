// The weekly fork watch (.github/workflows/fork-watch.yml): lists the forks of this repo that have new commits —
// a fork pushed in the last 7 days, each of its branches whose newest commit is from those 7 days and ahead of
// main — as one issue labelled fork-watch, "Fork watch — week of <Monday>". Last week's issue is closed. A fork whose
// calls fail is named in the issue and the run goes on. Tests: node --test ".github/scripts/*.test.mjs".
import { pathToFileURL } from 'node:url';

const DAY_MS = 86400000;
const WINDOW_MS = 7 * DAY_MS;
const LABEL = 'fork-watch';

/** The Monday (UTC) of the week `now` falls in, as YYYY-MM-DD. */
export function weekOf(now) {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const sinceMonday = (day.getUTCDay() + 6) % 7;
  day.setUTCDate(day.getUTCDate() - sinceMonday);
  return day.toISOString().slice(0, 10);
}

export function issueTitle(week) {
  return `Fork watch — week of ${week}`;
}

// one path segment, with the brackets and marks encodeURIComponent leaves alone encoded too, so it cannot end a link
const segment = (s) => encodeURIComponent(s).replace(/[()!'*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);

export function compareUrl(base, owner, repo, branch) {
  return `https://github.com/${base}/compare/main...${segment(owner)}:${segment(repo)}:${branch.split('/').map(segment).join('/')}`;
}

const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/[\r\n\u2028\u2029]+/g, ' ');

/**
 * Text a fork wrote (its name, branch, commit subjects), as a code span: GitHub renders no @mention, link, image or
 * HTML inside one. A pipe is escaped so the table cell holds, and the fence is longer than any run of backticks.
 */
export function code(text) {
  const s = cell(text);
  const longest = Math.max(0, ...(s.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence} ${s} ${fence}`;
}

/** The issue body: one table row per fork branch with new commits, then the forks that could not be read. */
export function renderIssue(rows, week, errors, base = process.env.GITHUB_REPOSITORY || 'coleworldla/StruKture') {
  const lines = [`Forks of ${base} with commits from the 7 days before the week of ${week}.`, ''];
  if (rows.length === 0) {
    lines.push('No fork has new commits this week.');
  } else {
    lines.push('| Fork | Branch | Ahead | Latest commit | Files | Latest subjects | Compare |');
    lines.push('|---|---|---|---|---|---|---|');
    for (const r of rows) {
      const subjects = r.subjects.slice(-3).reverse().map(code).join('<br>');
      lines.push(`| ${code(`${r.owner}/${r.repo}`)} | ${code(r.branch)} | ${Number(r.aheadBy)} | ${cell(r.latestDate.slice(0, 10))} | `
        + `${Number(r.filesChanged)} | ${subjects} | [compare](${compareUrl(base, r.owner, r.repo, r.branch)}) |`);
    }
  }
  if (errors.length > 0) {
    lines.push('', ...errors.map((e) => `- Could not read ${code(e)}`));
  }
  return `${lines.join('\n')}\n`;
}

const commitDate = (c) => c?.commit?.committer?.date ?? c?.commit?.author?.date ?? '';
const subjectOf = (c) => String(c?.commit?.message ?? '').split('\n')[0];

/**
 * One week's watch. `api`: forks(), branches(fork), compare(fork, branch) → GitHub's compare of main with the fork
 * branch, openIssues(label), createIssue(title, body, labels), closeIssue(number).
 */
export async function run(api, base, now = new Date()) {
  const since = now.getTime() - WINDOW_MS;
  const week = weekOf(now);
  const rows = [];
  const errors = [];
  for (const fork of await api.forks()) {
    if (!fork.pushed_at || Date.parse(fork.pushed_at) < since) continue;   // nothing new: no calls
    try {
      for (const branch of await api.branches(fork)) {
        const cmp = await api.compare(fork, branch.name);
        const commits = cmp?.commits ?? [];
        if (!cmp || !(cmp.ahead_by > 0) || commits.length === 0) continue;
        const latestDate = commitDate(commits[commits.length - 1]);
        if (!latestDate || Date.parse(latestDate) < since) continue;
        rows.push({
          owner: fork.owner.login, repo: fork.name, branch: branch.name, aheadBy: cmp.ahead_by, latestDate,
          filesChanged: (cmp.files ?? []).length, subjects: commits.map(subjectOf),
        });
      }
    } catch (error) {
      errors.push(`${fork.full_name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // the newest run is the only open one: earlier weeks' issues close, and a re-run replaces this week's
  for (const issue of await api.openIssues(LABEL)) await api.closeIssue(issue.number);
  const created = await api.createIssue(issueTitle(week), renderIssue(rows, week, errors, base), [LABEL]);
  return { week, rows, errors, issue: created?.number };
}

// ─── GitHub's REST API (the workflow's GITHUB_TOKEN) ────────────────────────────────────────────────────────────────

function restApi(base, token) {
  const call = async (method, path, body) => {
    const res = await fetch(`https://api.github.com${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'strukture-fork-watch',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status}`);
    return res.status === 204 ? null : res.json();
  };
  const pages = async (path) => {
    const all = [];
    for (let page = 1; ; page += 1) {
      const batch = await call('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
      all.push(...batch);
      if (batch.length < 100) return all;
    }
  };
  const ref = (branch) => branch.split('/').map(encodeURIComponent).join('/');
  return {
    forks: () => pages(`/repos/${base}/forks?sort=newest`),
    branches: (fork) => pages(`/repos/${fork.full_name}/branches`),
    // a fork's branch against this repo's main (USERNAME:branch names the fork in the same network)
    compare: (fork, branch) => call('GET', `/repos/${base}/compare/main...${encodeURIComponent(fork.owner.login)}:${ref(branch)}`),
    openIssues: async (label) => (await pages(`/repos/${base}/issues?state=open&labels=${encodeURIComponent(label)}`))
      .filter((issue) => !issue.pull_request),
    createIssue: (title, body, labels) => call('POST', `/repos/${base}/issues`, { title, body, labels }),
    closeIssue: (number) => call('PATCH', `/repos/${base}/issues/${number}`, { state: 'closed', state_reason: 'completed' }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!base || !token) {
    console.error('fork-watch: GITHUB_REPOSITORY and GITHUB_TOKEN are needed');
    process.exit(2);
  }
  const result = await run(restApi(base, token), base);
  console.log(`fork-watch: week of ${result.week}: ${result.rows.length} branch(es) with new commits, `
    + `${result.errors.length} fork(s) not read, issue #${result.issue}`);
}
