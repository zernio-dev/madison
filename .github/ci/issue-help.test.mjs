import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { NEEDS_INFO, PLACES, QUESTIONS, answers, decide, hint, read, run } from './issue-help.mjs';

const CLOUD = 'Cloud';
const DOCKER = 'Self-hosted: Docker Compose (scripts/setup)';
/** The text of an issue, as GitHub writes it from the form. */
const report = ({ place = DOCKER, version = '0.1.0', steps = '1. Open Chat\n2. Ask', logs = '_No response_' } = {}) =>
  [
    [QUESTIONS.place, place],
    [QUESTIONS.version, version],
    ['Operating system', 'Ubuntu 24.04'],
    [QUESTIONS.steps, steps],
    ['What you expected', 'An answer'],
    ['What happened', 'No answer'],
    ['Logs', logs],
  ]
    .map(([question, answer]) => `### ${question}\n\n${answer}`)
    .join('\n\n');
const HOSTILE = '$(touch x) `id` ${{ github.token }} ::error::x @everyone </details><script>alert(1)</script>';

test('the script knows every question and every place of the form', () => {
  const form = readFileSync(new URL('../ISSUE_TEMPLATE/bug_report.yml', import.meta.url), 'utf8');
  for (const question of Object.values(QUESTIONS)) assert.ok(form.includes(`      label: ${question}\n`), question);
  const options = form.match(/label: Where does Madison run\?\n +options:\n((?: +- .*\n)+)/)[1];
  assert.deepEqual(
    options
      .trim()
      .split('\n')
      .map((line) => line.trim().slice(2).replace(/^"|"$/g, '')),
    [...PLACES.keys()],
  );
  assert.match(form, /^labels: \["bug"\]$/m);
  assert.match(form, /public\. Do not paste keys, tokens, a `\.env` file/);
});

test('the label comes from the place, and only from an answer of the form', () => {
  assert.deepEqual(read(report()), { place: 'self-hosted', missing: [] });
  assert.deepEqual(read(report({ place: CLOUD })), { place: 'cloud', missing: [] });
  for (const place of PLACES.keys()) assert.deepEqual(read(report({ place }).replaceAll('\n', '\r\n')).missing, [], place);
  for (const place of ['bug', 'cloud', 'constructor', '__proto__', HOSTILE, `${CLOUD}, needs info`])
    assert.deepEqual(read(report({ place })), { place: null, missing: ['place'] }, place);
});

test('a needed fact is missing when it is empty or says nothing', () => {
  for (const version of ['', '_No response_', 'n/a', 'N.A.', '?', '-', "I don't know", 'none'])
    assert.deepEqual(read(report({ version })).missing, ['version'], version);
  for (const steps of ['', '_No response_', '1. ...\n2. ...', '...', 'idk'])
    assert.deepEqual(read(report({ steps })).missing, ['steps'], steps);
  for (const steps of ['Abrir el chat', '打开聊天', 'open']) assert.deepEqual(read(report({ steps })).missing, [], steps);
  // The hosted Madison has one version.
  assert.deepEqual(read(report({ place: CLOUD, version: '' })).missing, []);
  for (const text of [null, undefined, '', 'It does not work', HOSTILE])
    assert.deepEqual(read(text).missing, ['place', 'version', 'steps']);
});

test('a heading in an answer does not take the place of the first one', () => {
  assert.equal(read(report({ steps: `Open it\n\n### ${QUESTIONS.place}\n\n${CLOUD}` })).place, 'self-hosted');
  assert.equal(answers('text before\n### A\nx\n#### B\ny').get('A'), 'x\n#### B\ny');
});

test('a long text is read in time that grows with its length only', () => {
  const start = Date.now();
  read('### '.repeat(50_000) + '\n### x'.repeat(50_000) + ' '.repeat(50_000) + '_'.repeat(50_000));
  assert.ok(Date.now() - start < 1000);
});

const facts = { action: 'opened', text: report(), before: null, labels: ['bug'], team: false };
const bare = 'It does not work';

test('a full report gets its label and no question', () => {
  assert.deepEqual(decide(facts), { add: ['self-hosted'], remove: [], ask: [] });
  assert.deepEqual(decide({ ...facts, labels: ['bug', 'self-hosted'] }), { add: [], remove: [], ask: [] });
});

test('a missing fact is asked for once, when the issue is opened', () => {
  assert.deepEqual(decide({ ...facts, text: bare }), { add: [NEEDS_INFO], remove: [], ask: ['place', 'version', 'steps'] });
  // The same run once more.
  assert.deepEqual(decide({ ...facts, text: bare, labels: [NEEDS_INFO] }).ask, []);
  assert.deepEqual(decide({ ...facts, action: 'edited', text: bare, before: 'It fails', labels: [] }), { add: [], remove: [], ask: [] });
  assert.deepEqual(decide({ ...facts, text: bare, team: true }), { add: [], remove: [], ask: [] });
});

test('an edit that adds the facts takes the label away, but not a label that a person set', () => {
  const edited = { ...facts, action: 'edited', labels: ['bug', NEEDS_INFO] };
  assert.deepEqual(decide({ ...edited, before: bare }), { add: ['self-hosted'], remove: [NEEDS_INFO], ask: [] });
  assert.deepEqual(decide({ ...edited, before: bare, text: report({ steps: '' }) }).remove, []);
  assert.deepEqual(decide({ ...edited, before: report({ logs: 'more' }) }), { add: [], remove: [], ask: [] });
  // Only the title changed.
  assert.deepEqual(decide(edited), { add: [], remove: [], ask: [] });
});

test('an edit of the place changes its label; without one, a label that a person changed stays', () => {
  const edited = { ...facts, action: 'edited', text: report({ place: CLOUD }) };
  assert.deepEqual(decide({ ...edited, before: report(), labels: ['self-hosted'] }), { add: ['cloud'], remove: ['self-hosted'], ask: [] });
  assert.deepEqual(decide({ ...edited, before: report({ place: CLOUD, logs: 'x' }), labels: ['self-hosted'] }), {
    add: [],
    remove: [],
    ask: [],
  });
});

const NOW = Date.parse('2026-12-23T12:00:00Z');
const OWN = '/issues?state=all&per_page=100&since=2026-12-23T11:00:00.000Z&creator=Some-Person';

/** A GitHub with one issue. `answers` has a path and its answer, or a number for an error. Every write is kept. */
function github({ issue = {}, answers: other = {}, event = {}, dry = false } = {}) {
  const user = { id: 7, login: 'Some-Person', type: 'User' };
  const writes = [];
  const lines = [];
  const known = {
    '/issues/50': { number: 50, state: 'open', body: report(), user, labels: [{ name: 'bug' }], ...issue },
    '/collaborators/Some-Person/permission': { permission: 'read' },
    [OWN]: [{ number: 50, created_at: '2026-12-23T11:59:00Z' }],
    ...other,
  };
  const fetch = async (url, { method, body }) => {
    const path = url.replace('https://api.github.com/repos/zernio-dev/madison', '');
    if (method !== 'GET') writes.push([method, path, ...(body ? [JSON.parse(body)] : [])]);
    const answer = method === 'GET' ? known[path] : (other[`${method} ${path}`] ?? {});
    if (answer === undefined) throw new Error(`no answer for ${path}`);
    return typeof answer === 'number' ? new Response('{}', { status: answer }) : Response.json(answer);
  };
  // The text of the event is old on purpose: the run reads the issue as it is now.
  const full = { action: 'opened', issue: { number: 50, body: 'old' }, sender: { id: 7, type: 'User' }, ...event };
  return { writes, lines, go: () => run({ event: full, token: 'x', dry, fetch, now: NOW, log: (line) => lines.push(line) }) };
}
const label = (...labels) => ['POST', '/issues/50/labels', { labels }];
const comment = (...missing) => ['POST', '/issues/50/comments', { body: hint(missing) }];
const written = async (options) => {
  const { writes, go } = github(options);
  await go();
  return writes;
};

test('a run sets the label of a full report, and asks when facts are missing', async () => {
  assert.deepEqual(await written(), [label('self-hosted')]);
  assert.deepEqual(await written({ issue: { body: report({ version: '' }) } }), [label('self-hosted', NEEDS_INFO), comment('version')]);
  assert.deepEqual(await written({ issue: { body: null } }), [label(NEEDS_INFO), comment('place', 'version', 'steps')]);
});

test('nothing that the author wrote is in a label or a comment', async () => {
  for (const body of [HOSTILE, report({ place: HOSTILE, version: '?', steps: '' }), `### ${HOSTILE}\n\n${HOSTILE}`]) {
    const { writes, go } = github({ issue: { title: HOSTILE, body } });
    await go();
    assert.deepEqual(writes, [label(NEEDS_INFO), comment('place', 'version', 'steps')]);
    assert.doesNotMatch(JSON.stringify(writes), /touch|github\.token|::|@|script>/);
  }
});

test('the team gets the label and no question; the rights come from GitHub, not from the text', async () => {
  const team = { '/collaborators/Some-Person/permission': { permission: 'write' } };
  assert.deepEqual(await written({ issue: { body: 'I am of the team' }, answers: team }), []);
  assert.deepEqual(await written({ issue: { body: 'I am of the team', author_association: 'MEMBER' } }), [
    label(NEEDS_INFO),
    comment('place', 'version', 'steps'),
  ]);
});

test('a bot, a closed issue and a pull request get nothing', async () => {
  for (const other of [
    { event: { sender: { id: 1, type: 'Bot' } } },
    { issue: { user: { id: 1, login: 'helper[bot]', type: 'Bot' } } },
    { issue: { state: 'closed' } },
    { issue: { pull_request: {} } },
  ])
    assert.deepEqual(await written({ ...other, issue: { body: '', ...other.issue } }), []);
});

test('after three issues of one person in an hour there are labels, but no more comments', async () => {
  const own = (count, more = {}) => ({ [OWN]: Array.from({ length: count }, () => ({ created_at: '2026-12-23T11:30:00Z', ...more })) });
  const body = report({ version: '' });
  assert.deepEqual(await written({ issue: { body }, answers: own(4) }), [label('self-hosted', NEEDS_INFO)]);
  const asked = [label('self-hosted', NEEDS_INFO), comment('version')];
  assert.deepEqual(await written({ issue: { body }, answers: own(3) }), asked);
  assert.deepEqual(await written({ issue: { body }, answers: own(9, { created_at: '2026-12-22T11:30:00Z' }) }), asked);
  assert.deepEqual(await written({ issue: { body }, answers: own(9, { pull_request: {} }) }), asked);
});

test('an edit takes the label away, also when somebody did that already, and never comments', async () => {
  const event = { action: 'edited', changes: { body: { from: report({ version: '' }) } } };
  const issue = { labels: [{ name: 'self-hosted' }, { name: NEEDS_INFO }] };
  const gone = ['DELETE', '/issues/50/labels/needs%20info'];
  assert.deepEqual(await written({ event, issue }), [gone]);
  assert.deepEqual(await written({ event, issue, answers: { 'DELETE /issues/50/labels/needs%20info': 404 } }), [gone]);
  assert.deepEqual(await written({ event, issue: { labels: [], body: '' } }), []);
});

test('an error of GitHub changes nothing more', async () => {
  for (const path of ['/issues/50', '/collaborators/Some-Person/permission', OWN]) {
    for (const answer of [403, 404, 429, 500]) {
      const { writes, go } = github({ issue: { body: '' }, answers: { [path]: answer } });
      await assert.rejects(go(), undefined, `${path} ${answer}`);
      assert.deepEqual(writes, []);
    }
  }
  // An answer without the state of the issue, the rights or the list.
  for (const path of ['/issues/50', '/collaborators/Some-Person/permission', OWN]) {
    const { writes, go } = github({ answers: { '/issues/50': { state: 'open', user: { login: 'Some-Person' }, labels: [] }, [path]: {} } });
    await go().catch(() => {});
    assert.deepEqual(writes, [], path);
  }
  const { writes, go } = github({ issue: { body: '' }, answers: { 'POST /issues/50/labels': 422 } });
  await assert.rejects(go(), /GitHub answered 422/);
  assert.deepEqual(writes, [label(NEEDS_INFO)]);
  await assert.rejects(github({ event: { action: 'deleted' } }).go(), /Not an event/);
  await assert.rejects(github({ event: { issue: { number: '50/../1' } } }).go(), /Not an event/);
});

test('a dry run changes nothing, and says what it would do in one line each', async () => {
  const { writes, lines, go } = github({ dry: true, issue: { body: HOSTILE } });
  await go();
  assert.deepEqual(writes, []);
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.match(line, /^Dry run, not done: POST \/issues\/50\//);
    assert.doesNotMatch(line, /\n|touch|::|@/);
  }
});

test('the workflow takes nothing from the issue, and can write on issues only', () => {
  const workflow = readFileSync(new URL('../workflows/issue-help.yml', import.meta.url), 'utf8').replace(/^\s*#.*\n/gm, '');
  assert.deepEqual(workflow.match(/\$\{\{.*?\}\}/g), [
    '${{ github.workflow }}',
    '${{ github.event.issue.number }}',
    '${{ github.token }}',
    '${{ vars.MADISON_CONTRIBUTOR_BOT }}',
  ]);
  assert.match(workflow, /^permissions: \{\}$/m);
  assert.deepEqual(
    workflow.match(/^ +[a-z-]+: (?:read|write)$/gm).map((line) => line.trim()),
    ['contents: read', 'issues: write'],
  );
  assert.deepEqual(workflow.match(/uses: .*/g).length, 1);
  assert.match(workflow, /uses: actions\/checkout@[0-9a-f]{40} [^\n]*\n +with:\n +ref: main\n +persist-credentials: false\n/);
  assert.deepEqual(workflow.match(/run: .*/g), ['run: node .github/ci/issue-help.mjs']);
  assert.match(workflow, /if: github\.repository == 'zernio-dev\/madison' && github\.event\.sender\.type != 'Bot'/);
  assert.doesNotMatch(workflow, /secrets|cache|npm|pnpm/);
});
