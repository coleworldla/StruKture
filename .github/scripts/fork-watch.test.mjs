// The weekly fork watch: which forks have new commits, as one issue a week (node --test .github/scripts).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compareUrl, issueTitle, renderIssue, run, weekOf } from './fork-watch.mjs';

const BASE = 'coleworldla/StruKture';
const NOW = new Date('2026-12-09T12:00:00Z');
const daysAgo = (n) => new Date(NOW.getTime() - n * 86400000).toISOString();

const row = {
  owner: 'mara-vell', repo: 'StruKture', branch: 'fix/deck-slot', aheadBy: 4, latestDate: daysAgo(1), filesChanged: 3,
  subjects: ['fix(deck): one', 'fix(deck): two', 'fix(deck): three', 'fix(deck): four'],
};

describe('weekOf', () => {
  it('is the Monday of that week, in UTC', () => {
    assert.equal(weekOf(new Date('2026-12-09T12:00Z')), '2026-12-07');
    assert.equal(weekOf(new Date('2026-12-07T00:30Z')), '2026-12-07');
    assert.equal(weekOf(new Date('2026-12-13T23:59Z')), '2026-12-07');
  });
});

describe('issueTitle and compareUrl', () => {
  it('name the week and the fork branch', () => {
    assert.equal(issueTitle('2026-12-07'), 'Fork watch — week of 2026-12-07');
    assert.equal(compareUrl(BASE, 'mara-vell', 'StruKture', 'fix/deck-slot'),
      'https://github.com/coleworldla/StruKture/compare/main...mara-vell:StruKture:fix/deck-slot');
  });
});

describe('renderIssue', () => {
  it('has a row per fork branch: the compare link, how far ahead, and at most 3 subjects', () => {
    const body = renderIssue([row], '2026-12-07', []);
    assert.ok(body.includes(compareUrl(BASE, 'mara-vell', 'StruKture', 'fix/deck-slot')));
    assert.ok(body.includes('| 4 |'));
    assert.ok(body.includes('fix(deck): four'));
    assert.ok(body.includes('fix(deck): two'));
    assert.ok(!body.includes('fix(deck): one'));
  });

  it('says so when no fork has anything new', () => {
    assert.ok(renderIssue([], '2026-12-07', []).includes('No fork has new commits this week.'));
  });

  it('keeps a pipe in a commit subject from breaking the table', () => {
    const body = renderIssue([{ ...row, subjects: ['feat: a | b'] }], '2026-12-07', []);
    assert.ok(body.includes('feat: a \\| b'));
  });

  // a fork writes its own subjects and branch names: none of it may mention anyone, link, embed or run as HTML
  const outsideCode = (body) => body.replace(/(`+)[\s\S]*?\1/g, '');
  it('shows what a fork wrote as code, so it cannot @mention, link, embed an image or inject HTML', () => {
    const hostile = { ...row, branch: 'fix/@team', subjects: ['@cole see ![x](https://e.example/x.png) <img src=x> [y](https://e.example)'] };
    const body = renderIssue([hostile], '2026-12-07', ['mara-vell/StruKture: GET /x: HTTP 500 @cole']);
    const plain = outsideCode(body);
    assert.ok(!plain.includes('@'), 'no @ outside a code span');
    assert.ok(!plain.includes('!['), 'no image outside a code span');
    assert.ok(!plain.includes('<img'), 'no HTML outside a code span');
    assert.ok(!plain.includes('https://e.example'), 'no link outside a code span');
    assert.ok(body.includes('` @cole see ![x](https://e.example/x.png) <img src=x> [y](https://e.example) `'));
  });

  it('keeps a lone carriage return or a Unicode line break from ending the code span', () => {
    const CR = String.fromCharCode(13), LS = String.fromCharCode(0x2028), PS = String.fromCharCode(0x2029);
    const body = renderIssue([{ ...row, branch: `fix/a${LS}b`, subjects: [`fix${CR}@cole ![i](https://e.example/i.png)`, `x${PS}@team`] }], '2026-12-07', [`GET${CR}@cole`]);
    for (const ch of [CR, LS, PS]) assert.ok(!body.includes(ch), 'no line break a fork wrote survives');
    assert.ok(!outsideCode(body).includes('@'), 'no @ outside a code span');
  });

  it('fences a subject that holds backticks with a longer run of them', () => {
    const body = renderIssue([{ ...row, subjects: ['fix: the `x` key'] }], '2026-12-07', []);
    assert.ok(body.includes('`` fix: the `x` key ``'));
  });

  it('encodes the branch in the compare link, so a bracket cannot end the link early', () => {
    assert.equal(compareUrl(BASE, 'mara-vell', 'StruKture', 'fix/a)b(@x'),
      'https://github.com/coleworldla/StruKture/compare/main...mara-vell:StruKture:fix/a%29b%28%40x');
  });
});

function fakeApi({ failCompareFor = '', open = [] } = {}) {
  const calls = { branches: [], created: [], closed: [] };
  const forks = [
    { full_name: 'mara-vell/StruKture', name: 'StruKture', owner: { login: 'mara-vell' }, pushed_at: daysAgo(1) },
    { full_name: 'juno-hale/StruKture', name: 'StruKture', owner: { login: 'juno-hale' }, pushed_at: daysAgo(2) },
    { full_name: 'old-fork/StruKture', name: 'StruKture', owner: { login: 'old-fork' }, pushed_at: daysAgo(30) },
  ];
  const commit = (subject, date) => ({ commit: { message: `${subject}\n\nbody`, committer: { date } } });
  return {
    calls,
    async forks() { return forks; },
    async branches(fork) {
      calls.branches.push(fork.full_name);
      return [{ name: 'main' }, { name: 'feature/notes' }];
    },
    async compare(fork, branch) {
      if (fork.owner.login === failCompareFor) throw new Error('HTTP 502');
      if (branch === 'main') return { ahead_by: 0, commits: [], files: [] };
      return {
        ahead_by: 2,
        commits: [commit('feat: older', daysAgo(3)), commit('feat: newest', daysAgo(1))],
        files: [{ filename: 'a.ts' }, { filename: 'b.ts' }],
      };
    },
    async openIssues(label) {
      assert.equal(label, 'fork-watch');
      return open;
    },
    async createIssue(title, body, labels) { calls.created.push({ title, body, labels }); return { number: 99 }; },
    async closeIssue(n) { calls.closed.push(n); },
  };
}

describe('run', () => {
  it('reports the forks it read and names the one it could not, in one issue', async () => {
    const api = fakeApi({ failCompareFor: 'juno-hale' });
    await run(api, BASE, NOW);
    assert.equal(api.calls.created.length, 1);
    const { title, body, labels } = api.calls.created[0];
    assert.equal(title, 'Fork watch — week of 2026-12-07');
    assert.deepEqual(labels, ['fork-watch']);
    assert.ok(body.includes(compareUrl(BASE, 'mara-vell', 'StruKture', 'feature/notes')));
    assert.ok(body.includes('feat: newest'));
    assert.ok(body.includes('Could not read'));
    assert.ok(body.includes('juno-hale/StruKture'));
  });

  it('closes last week\'s open fork-watch issue', async () => {
    const api = fakeApi({ open: [{ number: 7, title: 'Fork watch — week of 2026-11-30' }] });
    await run(api, BASE, NOW);
    assert.deepEqual(api.calls.closed, [7]);
    assert.equal(api.calls.created.length, 1);
  });

  it('spends no calls on a fork nobody pushed to in the last 7 days', async () => {
    const api = fakeApi();
    await run(api, BASE, NOW);
    assert.ok(!api.calls.branches.includes('old-fork/StruKture'));
    assert.equal(api.calls.branches.length, 2);
  });

  it('leaves out a branch whose newest commit is older than 7 days', async () => {
    const api = fakeApi();
    api.compare = async () => ({ ahead_by: 1, commits: [{ commit: { message: 'old', committer: { date: daysAgo(10) } } }], files: [] });
    await run(api, BASE, NOW);
    assert.ok(api.calls.created[0].body.includes('No fork has new commits this week.'));
  });
});
