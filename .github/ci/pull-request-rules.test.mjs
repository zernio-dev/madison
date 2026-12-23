import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BOT, REPOSITORY, WEB, acts } from './github-bot.mjs';
import { COMMENTS, approvedLogins, decide, issueNumbers, run } from './pull-request-rules.mjs';

const bug = { state: 'open', labels: [{ name: 'bug' }] };
const facts = {
  action: 'opened',
  number: 50,
  state: 'open',
  exempt: false,
  byAuthor: true,
  closedHere: false,
  approved: false,
  issues: [bug],
  openNumbers: [50],
};
const step = (change) => {
  const { step: what, broken } = decide({ ...facts, ...change });
  return broken ? `${what} ${broken}` : what;
};

test('a pull request that names an open bug stays open', () => {
  assert.equal(step({}), 'leave');
  assert.equal(step({ issues: [{ state: 'closed', labels: [] }, bug] }), 'leave');
});

test('with no open bug it is closed: no issue, a closed one, one with another label, a pull request', () => {
  assert.equal(step({ issues: [] }), 'close bug');
  assert.equal(step({ issues: [{ ...bug, state: 'closed' }] }), 'close bug');
  assert.equal(step({ issues: [{ ...bug, labels: [{ name: 'question' }] }] }), 'close bug');
  assert.equal(step({ issues: [{ ...bug, pull_request: {} }] }), 'close bug');
});

test('an approved person needs no bug, and has the same limit', () => {
  assert.equal(step({ approved: true, issues: [] }), 'leave');
  assert.equal(step({ approved: true, issues: [], openNumbers: [1, 2, 3, 50] }), 'close limit');
});

test('the team is exempt from both rules', () => {
  assert.equal(step({ exempt: true, issues: [], openNumbers: [1, 2, 3, 4, 50] }), 'leave');
});

test('the fourth open pull request is closed, and of two at the same time only the later one', () => {
  assert.equal(step({ openNumbers: [1, 2, 50] }), 'leave');
  assert.equal(step({ openNumbers: [1, 2, 3, 50] }), 'close limit');
  assert.equal(step({ openNumbers: [1, 2, 50, 51] }), 'leave');
  assert.equal(step({ number: 51, openNumbers: [1, 2, 50, 51] }), 'close limit');
  // The list may not have the new one yet.
  assert.equal(step({ openNumbers: [1, 2, 3] }), 'close limit');
});

test('opened again by its author it comes after the others; opened again by a maintainer it stays', () => {
  assert.equal(step({ action: 'reopened', number: 1, openNumbers: [1, 2, 3] }), 'leave');
  assert.equal(step({ action: 'reopened', number: 1, openNumbers: [1, 2, 3, 4] }), 'close limit');
  assert.equal(step({ action: 'reopened', byAuthor: false, issues: [] }), 'leave');
});

test('an edit opens only one that this workflow closed, and only when the rules are met', () => {
  const closed = { action: 'edited', state: 'closed', closedHere: true, openNumbers: [] };
  assert.equal(step(closed), 'reopen');
  assert.equal(step({ ...closed, issues: [] }), 'leave');
  assert.equal(step({ ...closed, number: 1, openNumbers: [2, 3, 4] }), 'leave');
  assert.equal(step({ ...closed, closedHere: false }), 'leave');
  assert.equal(step({ action: 'edited', issues: [] }), 'leave');
});

test('one that was closed before the run started stays closed, with no comment', () => {
  assert.equal(step({ state: 'closed', issues: [] }), 'leave');
});

test('the issues that a text names', () => {
  assert.deepEqual(
    issueNumbers('Fixes #12, zernio-dev/madison#13 and (https://github.com/zernio-dev/madison/issues/14#issuecomment-9).'),
    [12, 13, 14],
  );
  assert.deepEqual(issueNumbers('Fixes #12\r\nfixes #12'), [12]);
  for (const text of [
    null,
    '',
    'Fixes #',
    'other/madison#12',
    'x-zernio-dev/madison#12',
    'https://github.com/other/madison/issues/12',
    'https://github.com/zernio-dev/madison/pull/12',
    '#12abc',
    '#1234567890',
    '<!-- Fixes #12 -->',
    '<!-- Fixes #12',
  ])
    assert.deepEqual(issueNumbers(text), [], String(text));
  assert.equal(issueNumbers(Array.from({ length: 1000 }, (_, i) => `#${i + 1}`).join(' ')).length, 5);
  // A long text is read in time that grows with its length only.
  const start = Date.now();
  issueNumbers('<!--'.repeat(20_000) + '-->#'.repeat(20_000) + 'zernio-dev/'.repeat(20_000));
  assert.ok(Date.now() - start < 1000);
});

test('the list: comments, empty lines and the case do not matter; it starts empty', () => {
  assert.deepEqual(approvedLogins('# a comment\n\n Some-Person \r\nother # why\n'), ['some-person', 'other']);
  assert.deepEqual(approvedLogins(readFileSync(new URL('../approved-contributors.txt', import.meta.url), 'utf8')), []);
});

const NOW = Date.parse('2026-12-23T12:00:00Z');

/** A GitHub with one pull request. `answers` has a path and its answer, or a number for an error. Every write is kept. */
function github({ pr = {}, answers = {}, action = 'opened', list = '', sender = { id: 7, type: 'User' }, dry = false } = {}) {
  const user = { id: 7, login: 'Some-Person', type: 'User' };
  const writes = [];
  const lines = [];
  const reads = [];
  const known = {
    '/issues/50': { number: 50, state: 'open', body: 'Fixes #12', user, closed_by: { login: BOT }, pull_request: {}, ...pr },
    '/collaborators/Some-Person/permission': { permission: 'read' },
    '/pulls?state=open&per_page=100&page=1': [{ number: 50, user }],
    '/issues/12': bug,
    '/issues/50/comments?per_page=100': [],
    '/pulls?state=closed&sort=created&direction=desc&per_page=100': [],
    ...answers,
  };
  const fetch = async (url, { method, body }) => {
    const path = url.replace('https://api.github.com/repos/zernio-dev/madison', '');
    if (method === 'GET') reads.push(path);
    else writes.push([method, path, JSON.parse(body)]);
    const given = method === 'GET' ? known[path] : (answers[`${method} ${path}`] ?? {});
    const answer = typeof given === 'function' ? given() : given;
    if (answer === undefined) throw new Error(`no answer for ${path}`);
    return typeof answer === 'number' ? new Response('{}', { status: answer }) : Response.json(answer);
  };
  // The text of the event is old on purpose: the run reads the pull request as it is now.
  const event = { action, pull_request: { number: 50, body: 'old' }, sender };
  return { writes, lines, reads, go: () => run({ event, token: 'x', list, dry, fetch, now: NOW, log: (line) => lines.push(line) }) };
}
const closing = (rule) => [
  ['POST', '/issues/50/comments', { body: COMMENTS[rule] }],
  ['PATCH', '/pulls/50', { state: 'closed' }],
];

test('a run changes nothing when the rules are met', async () => {
  for (const good of [
    {},
    { pr: { body: null }, list: 'some-person' },
    { pr: { body: null }, answers: { '/collaborators/Some-Person/permission': { permission: 'write' } } },
    { pr: { body: null, user: { id: 9, login: 'helper[bot]', type: 'Bot' }, head: { repo: { full_name: 'zernio-dev/madison' } } } },
  ]) {
    const { writes, go } = github(good);
    await go();
    assert.deepEqual(writes, []);
  }
});

test('a run comments and then closes, and what the author wrote is not in the comment', async () => {
  const hostile = '$(touch x) `id` ${{ github.token }} ::error::x @everyone </details><script>';
  for (const bad of [
    { pr: { title: hostile, body: hostile, head: { ref: hostile, repo: null } } },
    // An issue that is not there, and one that moved to another repository.
    { answers: { '/issues/12': 404 } },
    { answers: { '/issues/12': 301 } },
  ]) {
    const { writes, go } = github(bad);
    await go();
    assert.deepEqual(writes, closing('bug'));
    for (const text of Object.values(COMMENTS)) assert.doesNotMatch(text, /touch|github\.token|::|@|script/);
  }
});

test('the open pull requests are counted over more than one page, and only those of the author', async () => {
  const other = Array.from({ length: 98 }, (_, i) => ({ number: i + 100, user: { id: 1 } }));
  const own = (...numbers) => numbers.map((number) => ({ number, user: { id: 7 } }));
  const { writes, go } = github({
    answers: {
      '/pulls?state=open&per_page=100&page=1': [...other, ...own(1, 2)],
      '/pulls?state=open&per_page=100&page=2': own(3, 50),
    },
  });
  await go();
  assert.deepEqual(writes, closing('limit'));
});

test('a corrected text opens it again', async () => {
  const { writes, go } = github({ action: 'edited', pr: { state: 'closed' }, answers: { '/pulls?state=open&per_page=100&page=1': [] } });
  await go();
  assert.deepEqual(writes, [['PATCH', '/pulls/50', { state: 'open' }]]);
});

const OPEN = '/pulls?state=open&per_page=100&page=1';
const RIGHTS = '/collaborators/Some-Person/permission';

test('an edit reads as little as it can: many edits must not use up the calls of the repository', async () => {
  const reads = async (options) => {
    const { writes, reads: made, go } = github({ action: 'edited', ...options });
    assert.deepEqual(await go(), { step: 'leave' });
    assert.deepEqual(writes, []);
    return made;
  };
  const many = Array.from({ length: 30 }, (_, i) => `#${i + 100}`).join(' ');
  // It is open, or a person closed it: one read, whatever the text says.
  for (const body of ['', 'Fixes #12', many]) {
    assert.deepEqual(await reads({ pr: { body } }), ['/issues/50']);
    assert.deepEqual(await reads({ pr: { body, state: 'closed', closed_by: { login: 'some-person' } } }), ['/issues/50']);
    assert.deepEqual(await reads({ pr: { body, state: 'closed', closed_by: null } }), ['/issues/50']);
  }
  // This workflow closed it, and the text still names no open bug: nothing more than the issues.
  assert.deepEqual(await reads({ pr: { body: '', state: 'closed' } }), ['/issues/50']);
  const wrong = Object.fromEntries([100, 101, 102, 103, 104].map((number) => [`/issues/${number}`, 404]));
  assert.deepEqual(await reads({ pr: { body: many, state: 'closed' }, answers: wrong }), ['/issues/50', ...Object.keys(wrong)]);
  // The rules are met, but three others are open.
  const three = [1, 2, 3].map((number) => ({ number, user: { id: 7 } }));
  assert.deepEqual(await reads({ pr: { state: 'closed', body: `#12 ${many}` }, answers: { [OPEN]: three } }), [
    '/issues/50',
    '/issues/12',
    RIGHTS,
    OPEN,
  ]);
});

test('some that open again in the same moment do not get over the limit', async () => {
  const lists = [[], [1, 2, 3, 50].map((number) => ({ number, user: { id: 7 } }))];
  const { writes, go } = github({ action: 'edited', pr: { state: 'closed' }, answers: { [OPEN]: () => lists.shift() } });
  assert.deepEqual(await go(), { step: 'close', broken: 'limit' });
  assert.deepEqual(writes, [['PATCH', '/pulls/50', { state: 'open' }], ...closing('limit')]);
});

test('an error of GitHub closes nothing', async () => {
  for (const path of ['/issues/50', '/collaborators/Some-Person/permission', '/pulls?state=open&per_page=100&page=1', '/issues/12']) {
    for (const status of [403, 429, 500]) {
      const { writes, go } = github({ answers: { [path]: status } });
      await assert.rejects(go(), /GitHub answered/);
      assert.deepEqual(writes, [], `${path} ${status}`);
    }
  }
  // These are read only before a close.
  for (const path of ['/issues/50/comments?per_page=100', '/pulls?state=closed&sort=created&direction=desc&per_page=100']) {
    for (const answer of [403, 500, {}]) {
      const { writes, go } = github({ pr: { body: '' }, answers: { [path]: answer } });
      await assert.rejects(go());
      assert.deepEqual(writes, [], path);
    }
  }
  // An answer with no list, or an issue with no labels.
  for (const answers of [{ '/pulls?state=open&per_page=100&page=1': {} }, { '/issues/12': { state: 'open' } }]) {
    const { writes, go } = github({ answers });
    await assert.rejects(go());
    assert.deepEqual(writes, []);
  }
  const unknown = github({ pr: { body: '' }, answers: { '/collaborators/Some-Person/permission': {} } });
  await assert.rejects(unknown.go(), /rights/);
  assert.deepEqual(unknown.writes, []);
  // The comment failed: not closed without a reason.
  const { writes, go } = github({ pr: { body: '' }, answers: { 'POST /issues/50/comments': 403 } });
  await assert.rejects(go(), /GitHub answered 403/);
  assert.deepEqual(writes, closing('bug').slice(0, 1));
});

test('the same comment is not written twice on one pull request, and another person cannot stop it', async () => {
  const again = (login) => ({
    pr: { body: '' },
    answers: { '/issues/50/comments?per_page=100': [{ user: { login }, body: COMMENTS.bug }] },
  });
  const first = github(again(BOT));
  await first.go();
  assert.deepEqual(first.writes, closing('bug').slice(1));
  const second = github(again('some-person'));
  await second.go();
  assert.deepEqual(second.writes, closing('bug'));
});

test('a person with five closed ones in an hour gets no more comments', async () => {
  const closed = (count, created_at, id = 7) => ({
    '/pulls?state=closed&sort=created&direction=desc&per_page=100': Array.from({ length: count }, () => ({ user: { id }, created_at })),
  });
  const writes = async (answers) => {
    const made = github({ pr: { body: '' }, answers });
    await made.go();
    return made.writes;
  };
  assert.deepEqual(await writes(closed(5, '2026-12-23T11:30:00Z')), closing('bug').slice(1));
  assert.deepEqual(await writes(closed(4, '2026-12-23T11:30:00Z')), closing('bug'));
  assert.deepEqual(await writes(closed(9, '2026-12-23T10:30:00Z')), closing('bug'));
  assert.deepEqual(await writes(closed(9, '2026-12-23T11:30:00Z', 8)), closing('bug'));
});

test('a bot, as the author or as the one who acts, gets no answer', async () => {
  for (const bot of [
    { pr: { body: '', user: { id: 9, login: 'helper[bot]', type: 'Bot' } } },
    { pr: { body: '' }, sender: { id: 9, type: 'Bot' } },
  ]) {
    const { writes, go } = github(bot);
    assert.deepEqual(await go(), { step: 'leave' });
    assert.deepEqual(writes, []);
  }
});

test('a draft has the same rules', async () => {
  const { writes, go } = github({ pr: { body: '', draft: true } });
  await go();
  assert.deepEqual(writes, closing('bug'));
});

test('an edit while the first run works still counts: the text is right now, and the pull request is closed', async () => {
  const { writes, go } = github({ action: 'edited', pr: { state: 'closed' } });
  await go();
  assert.deepEqual(writes, [['PATCH', '/pulls/50', { state: 'open' }]]);
});

test('without the variable a run changes nothing, and says what it would do', async () => {
  for (const value of [undefined, '', 'false', 'True', 'true ', '1']) assert.equal(acts(value), false, String(value));
  assert.equal(acts('true'), true);
  const hostile = '$(touch x) ::error::x @everyone';
  const { writes, lines, go } = github({ dry: true, pr: { title: hostile, body: hostile } });
  assert.deepEqual(await go(), { step: 'close', broken: 'bug' });
  assert.deepEqual(writes, []);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^Dry run, not done: POST \/issues\/50\/comments /);
  assert.match(lines[1], /^Dry run, not done: PATCH \/pulls\/50 /);
  // One line each, and nothing that the author wrote.
  for (const line of lines) assert.doesNotMatch(line, /\n|touch|::|@/);
  // Dry is also the default of the script.
  let wrote = false;
  const answer = { number: 50, state: 'open', body: '', user: { id: 7, login: 'a', type: 'User' }, permission: 'read' };
  await run({
    event: { action: 'opened', pull_request: { number: 50 }, sender: { id: 7, type: 'User' } },
    token: 'x',
    list: '',
    log: () => {},
    fetch: async (url, { method }) => {
      wrote ||= method !== 'GET';
      return Response.json(/\/issues\/50$|permission$/.test(url) ? answer : []);
    },
  });
  assert.equal(wrote, false);
});

test('each comment says in one sentence how the pull request opens again', () => {
  for (const text of Object.values(COMMENTS)) assert.equal(text.match(/\*\*To open it again, [^*]*opens by itself\.\*\*/g)?.length, 1);
  assert.equal(WEB, `https://github.com/${REPOSITORY}`);
});

test('the workflow takes nothing from the pull request, and can write on pull requests only', () => {
  const workflow = readFileSync(new URL('../workflows/pull-request-rules.yml', import.meta.url), 'utf8').replace(/^\s*#.*\n/gm, '');
  assert.deepEqual(workflow.match(/\$\{\{.*?\}\}/g), [
    '${{ github.workflow }}',
    '${{ github.event.pull_request.number }}',
    "${{ github.event.action == 'reopened' }}",
    '${{ github.token }}',
    '${{ vars.MADISON_CONTRIBUTOR_BOT }}',
  ]);
  assert.match(workflow, /^permissions: \{\}$/m);
  assert.deepEqual(
    workflow.match(/^ +[a-z-]+: (?:read|write)$/gm).map((line) => line.trim()),
    ['contents: read', 'issues: read', 'pull-requests: write'],
  );
  assert.deepEqual(workflow.match(/uses: .*/g).length, 1);
  assert.match(workflow, /uses: actions\/checkout@[0-9a-f]{40} [^\n]*\n +with:\n +ref: main\n +persist-credentials: false\n/);
  assert.deepEqual(workflow.match(/run: .*/g), ['run: node .github/ci/pull-request-rules.mjs']);
  assert.match(workflow, /if: github\.repository == 'zernio-dev\/madison' && /);
  assert.doesNotMatch(workflow, /secrets|cache|npm|pnpm/);
});
