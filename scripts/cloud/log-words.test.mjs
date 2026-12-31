// The list of texts and the log sender together, over the whole source: what a real line becomes, and what never leaves.
// Run: node --test scripts/cloud/log-words.test.mjs (after an install: it reads the source with vite's parser)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { before, test } from 'node:test';

import { lineReader } from '../../infra/worker/src/log-sender/lines.ts';
import { sendLines } from '../../infra/worker/src/log-sender/send.ts';
import { alertLine, logLine } from '../../infra/worker/src/log-line.ts';
import { logger } from '../../packages/core/logger.ts';
import { reportError } from '../../packages/errors/src/index.ts';
import { FAKE_SECRETS } from '../../packages/errors/src/leaks.ts';
import { pausedText } from '../../packages/errors/src/paused.ts';
import { logWords, routeOf, wordsOf } from './log-words.mjs';

const WORKSPACE = `w${'a1'.repeat(12)}`;
const JOB = 'b2'.repeat(12);
let read;
before(async () => {
  read = lineReader(await logWords());
});

/** What `write` logs, as the platform gives it to the sender, and then the body that would leave. */
async function sentBy(t, write, item = {}) {
  const logs = [];
  for (const level of ['log', 'warn', 'error']) {
    t.mock.method(console, level, (...message) => logs.push({ timestamp: 1_798_000_000_000, level, message }));
  }
  try {
    await write();
  } finally {
    t.mock.restoreAll();
  }
  const run = { event: null, eventTimestamp: 1, scriptName: 'madison', outcome: 'ok', logs, exceptions: [], ...item };
  let body = '[]';
  const fetchImpl = async (_url, init) => {
    body = init.body;
    return new Response('{}');
  };
  const destination = { LOG_DESTINATION_URL: 'https://logs.example/in', LOG_DESTINATION_TOKEN: 'fake' };
  await sendLines(read([run]), destination, { fetchImpl });
  return JSON.parse(body);
}

test('the parts of a text, with a constant of the file in its place', async () => {
  const { parseSync } = await import(createRequire(new URL('../../apps/web/package.json', import.meta.url)).resolve('vite'));
  const { texts, names } = wordsOf(
    (file, source) => parseSync(file, source).program,
    'a.ts',
    "const LIMIT = 'too many runs';\nclass OwnError extends Error {}\nlog(`run ${id} failed: ${LIMIT} ` + `in ${n} days`);\nlog(`${a}: ${b}`);",
  );
  assert.deepEqual(names, ['OwnError']);
  assert.ok(
    texts.some((parts) => JSON.stringify(parts) === '["run "," failed: too many runs in "," days"]'),
    JSON.stringify(texts),
  );
  assert.ok(!texts.some((parts) => parts.join('') === ': '), 'a text with no word of its own fits every line');
});

test('a short text counts only where it is logged, also through a constant or a parameter', async () => {
  const { parseSync } = await import(createRequire(new URL('../../apps/web/package.json', import.meta.url)).resolve('vite'));
  const source = `
    const WHY = 'no answer';
    const button = 'Contact Us';
    function inTime(what, call) { reportError({ where: \`chat: \${what}\`, error: new Error(WHY) }); }
    inTime('reading it', () => 'Winter Coats');
    const help = 'This text has four words';`;
  const { texts } = wordsOf((file, code) => parseSync(file, code).program, 'a.ts', source);
  assert.deepEqual(
    new Set(texts.map((parts) => parts.join('…'))),
    new Set(['no answer', 'chat: …', 'reading it', 'This text has four words']),
  );
});

test('a route has the name that the framework gives it', () => {
  assert.equal(routeOf('(app)/chats/[id]/page.tsx'), '/chats/:id');
  assert.equal(routeOf('api/auth/[...all]/route.ts'), '/api/auth/:all+');
  assert.equal(routeOf('page.tsx'), '/');
  assert.equal(routeOf('api/chat/helpers.ts'), null);
});

test('real lines keep what an alert needs', async (t) => {
  const lines = await sentBy(t, () => {
    logger.info('Agent job started', {
      kind: 'daily-review',
      jobId: JOB,
      reason: 'a person asked',
      workspaceId: WORKSPACE,
      customerId: '123',
    });
    logger.info('Kill switch off', { day: '2026-12-30' });
    reportError({
      where: `job ${JOB} (daily-review) of workspace ${WORKSPACE}`,
      error: new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ECONNRESET' }) }),
      text: 'no',
      log: (line) => logger.warn(line, { workspaceId: WORKSPACE }),
    });
    logger.error('PAGE STAFF: Madison cloud: kill switch on', { text: 'the spend of today' });
    logLine(`workspace ${WORKSPACE}: the line does not move: Network connection lost.`);
    logLine('run 0a1b: ms from its start: sandbox asked 12, first word 4100; brain: 3 files, 900 bytes');
    logLine(`workspace: run 0a1b failed: Lola's boots`);
    logger.error('error 123456 GET /api/chat/sessions/:id: RangeError: Invalid time value');
    for (const code of ['UND_ERR_SOCKET', 'UND_ERR_LOLAS_BOOTS']) {
      const error = new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code }) });
      reportError({ where: `job ${JOB} (daily-review)`, error, text: 'no', log: (line) => logger.warn(line) });
    }
  });
  const short = lines.map(({ timestamp, worker, trigger, ...line }) => line);
  assert.deepEqual(short[0], { level: 'info', kind: 'Agent job started', workspaceId: WORKSPACE, jobId: JOB, jobKind: 'daily-review' });
  const { errorId, ...failed } = short[1];
  assert.match(errorId, /^[2-9A-Z]{8}$/);
  assert.deepEqual(failed, {
    level: 'error',
    kind: 'error job (daily-review): TypeError: fetch failed <- Error ECONNRESET: …',
    workspaceId: WORKSPACE,
    jobId: JOB,
    jobKind: 'daily-review',
  });
  assert.deepEqual(short[2], { level: 'error', kind: 'PAGE STAFF: Madison cloud: kill switch on', staff: true });
  assert.deepEqual(short[3], {
    level: 'warn',
    kind: 'workspace …: the line does not move: Network connection lost.',
    workspaceId: WORKSPACE,
  });
  assert.deepEqual(short[4], { level: 'info', kind: 'run times', ms_sandbox_asked: 12, ms_first_word: 4100 });
  assert.deepEqual(short[5], { level: 'warn', kind: 'workspace: run … failed: …' });
  assert.deepEqual(short[6], { level: 'error', kind: 'error GET /api/chat/sessions/:id: RangeError: …', errorId: '123456' });
  assert.match(short[7].kind, /<- Error UND_ERR_SOCKET: …$/);
  assert.match(short[8].kind, /<- Error …$/, 'a code that undici does not have stays');
  assert.equal(short.length, 9, 'a line of a normal day that no alert needs stays');
});

/** The one line that `write` gives: its level, its kind and its job. */
async function oneLine(t, write) {
  const lines = await sentBy(t, write);
  assert.equal(lines.length, 1);
  const [{ level, kind, jobId, jobKind }] = lines;
  return { level, kind, jobId, jobKind };
}

test('a failed job keeps its job, also when the workspace Worker logged what happened', async (t) => {
  // The lines of closeJobRow (apps/scheduler/src/cloud/jobs.ts); its own test looks at the same form.
  const place = `job ${JOB} (daily-review) of workspace ${WORKSPACE}`;
  const job = { level: 'error', jobId: JOB, jobKind: 'daily-review' };
  assert.deepEqual(await oneLine(t, () => logger.error(`error ABCDEFGH ${place}: agent job timed out`)), {
    ...job,
    kind: 'error job (daily-review): …',
  });
  assert.deepEqual(await oneLine(t, () => logger.error(`error ABCDEFGH ${place}: what went wrong is in the other line with this id`)), {
    ...job,
    kind: 'error job (daily-review): what went wrong is in the other line with this id',
  });
});

test('a failed job says what kind of failure it was', async (t) => {
  const kindOf = async (error) => (await oneLine(t, () => logger.error(`error ABCDEFGH job ${JOB} (daily-review): ${error}`))).kind;
  const start = 'error job (daily-review): ';
  const cap = await kindOf(`a cap of the workspace: ${pausedText(new Date('2026-12-22T00:00:00Z'))}`);
  assert.match(
    cap,
    /^error job \(daily-review\): a cap of the workspace: Madison is paused for this workspace because of unusually high use/,
  );
  assert.equal(
    await kindOf('invalid_result: agent output did not match the daily-review schema: Lola'),
    `${start}invalid_result: agent output did not match the daily-review schema: …`,
  );
  assert.equal(await kindOf('internal: Lola'), `${start}internal: …`);
});

test('a word with a hyphen leaves only as a kind of job, or where Madison logs it', async (t) => {
  for (const word of ['off-brand', 'search-term', 'new-campaign'])
    assert.doesNotMatch(
      (await oneLine(t, () => logger.error(`error ABCDEFGH chat: reading the chat: Error: ${word}`))).kind,
      new RegExp(word),
    );
});

test('a database error keeps its code, and a hang of a chat says what it was', async (t) => {
  const { default: pg } = await import(createRequire(new URL('../../packages/core/package.json', import.meta.url)).resolve('pg'));
  const cause = Object.assign(new pg.DatabaseError('canceling statement due to statement timeout', 1, 'error'), { code: '57014' });
  const failed = Object.assign(new Error('Failed query: select 1 from x\nparams: Lola', { cause }), { name: 'DrizzleQueryError' });
  const { kind } = await oneLine(t, () => reportError({ where: 'GET /api/chats', error: failed, text: 'no' }));
  assert.match(kind, /DrizzleQueryError: Failed query: … <- error 57014: canceling statement due to statement timeout$/);
  const error = new Error('the workspace object gave no answer in 20 s');
  const late = await oneLine(t, () => reportError({ where: 'chat: reading the chat', error, text: 'no' }));
  assert.equal(late.kind, 'error chat: reading the chat: Error: the workspace object gave no answer in … s');
});

test('each line of the workspace Worker about a failure leaves, and those of a normal day stay', async (t) => {
  const W = `workspace ${WORKSPACE}`;
  const failures = [
    'workspace: alarm not set: x',
    `${W}: run 0a1b hangs; the object starts afresh`,
    `${W}: 1 run(s) cut off by a restart: job of 312 s; last sign of life 12 s ago; isolate 2 s old; own restart: no`,
    `${W}: alarm not set: x`,
    `${W}: a mark for the log is not written: x`,
    `${W}: the model of a cut job is not known: x`,
    `${W}: the storage is not in step: x`,
    `outbound anthropic: upstream answered 101`,
    `outbound ${WORKSPACE} ai: 120 tokens not counted: TypeError`,
    `limits ${WORKSPACE}: 30 s of sandbox time not counted: x`,
    `limits ${WORKSPACE}: no web search, the limits could not be read: x`,
    'workspace: sandbox time not counted: x',
    `${W}: chat c1: brain edits not staged (x)`,
    `${W}: chat c1: published brain files not pruned (x)`,
    `${W}: chat c1: an image of its history is left out: x`,
    `${W}: run 0a1b has no room for a request of 90 bytes`,
    `${W}: run 0a1b reads too much of the brain mount`,
    `${W}: run 0a1b sends too many requests; those over its share are refused`,
    `outbound ${WORKSPACE}: too many lines; the rest of this minute is left out`,
    `${W}: the shared HOME is put aside; its chats start new CLI sessions`,
    `${W}: short model call: answer 500`,
    `${W}: ad changes, batch b1: no answer to a call of 3 (TimeoutError)`,
    `${W}: ad changes, batch b1: a call of 3 -> 500`,
    `${W}: ad change a1 of chat c1: confirm -> 502`,
    `${W}: run 0a1b: the note of the menus is left out: the note of the menus took more than 20 s`,
    `keys ${WORKSPACE}: anthropic-api-key: the row does not open`,
    `keys ${WORKSPACE}: zernio: no MADISON_SECRET_KEY`,
  ];
  for (const line of failures) {
    const sent = await sentBy(t, () => logLine(line));
    assert.deepEqual([sent.length, sent[0]?.level], [1, 'warn'], line);
    assert.notEqual(sent[0].kind, '…', line);
  }
  const [key] = await sentBy(t, () => logLine(`keys ${WORKSPACE}: gemini-api-key: the row does not open`));
  assert.equal(key.kind, 'keys …: gemini-api-key: the row does not open');
  for (const line of [
    `${W}: chat c1 went on without its waiting message`,
    `${W}: ad change a1 of chat c1: confirm -> 200`,
    'Lola did not come',
  ])
    assert.deepEqual(await sentBy(t, () => logLine(line)), [], line);
});

test('a line with hundreds of places or causes takes no more time than another', () => {
  const lines = [`error ABCDEFGH ${'a person wrote this: '.repeat(240)}`, `Error: ${'workspace a: run b failed: c <- '.repeat(300)}`];
  const start = performance.now();
  for (const line of lines) {
    const logs = Array.from({ length: 50 }, () => ({ timestamp: 1, level: 'error', message: [line] }));
    assert.equal(read([{ event: null, eventTimestamp: 1, scriptName: 'madison', outcome: 'ok', logs, exceptions: [] }]).length, 50);
  }
  // Each of the two took more than seven seconds without its limit.
  assert.ok(performance.now() - start < 5_000);
});

test('no chat text, brain text, key, token, email, IP address, cookie or query value leaves', async (t) => {
  const PRIVATE = {
    ...FAKE_SECRETS,
    chat: 'please stop the winter sale campaign of Lola Shoes',
    brain: 'Our margin on boots is 31 percent',
    file: 'clients/lola-shoes-margins.md',
    ip: '203.0.113.77',
    ip6: '2001:db8::7a3f',
    cookie: 'better-auth.session_token=fakeCookieValue.sig',
    query: 'https://shop.example/thanks?order=9913&mail=lola',
  };
  // Also the single words: a part of a private text is private.
  const looked = [
    ...Object.values(PRIVATE),
    'Lola',
    'lola',
    'margin',
    'boots',
    'winter',
    '9913',
    '203.0',
    'fakeCookie',
    'FAKE0',
    'f4cef4ce',
    'gateway.fake',
  ];
  const seen = [];
  for (const [name, value] of Object.entries(PRIVATE)) {
    const error = Object.assign(new Error(value, { cause: Object.assign(new Error(value), { code: value }) }), {
      status: value,
      name: value,
    });
    const lines = await sentBy(
      t,
      () => {
        const names = [
          'jobId',
          'workspaceId',
          'kind',
          'by',
          'approvedBy',
          'reason',
          'text',
          'customerId',
          'statusCode',
          'errorType',
          'errorCauseCode',
        ];
        const fields = Object.fromEntries([...names, 'level', 'message', 'errorStack'].map((key) => [key, value]));
        logger.error(value);
        logger.error('Routines failed', { error });
        logger.error('Routines failed', { ...fields, error: value });
        logger.warn(`Order for alerts dropped: ${value}`, fields);
        logger.info('Agent job started', fields);
        logger.info('Sweep finished', { ...fields, ms_first_word: value });
        reportError({ where: value, error, text: value });
        reportError({ where: 'GET /api/chats', error, text: value, log: (line) => logger.error(line, fields) });
        reportError({ where: `job ${value} (${value})`, error: value, text: value });
        logLine(`workspace ${value}: the line does not move: ${value}`);
        logLine(`run ${value}: ms from its start: ${value} 12, first word ${value}`);
        logLine(`workspace: run ${value} failed: ${value}`);
        alertLine(`ALERT outbound ${value} ai: ${value}`);
        alertLine(`PAGE STAFF: workspace ${value}: ${value}`);
        // A library that writes to the console itself.
        console.error('[lib]', error, { value }, value);
        console.error(`[lib] GET ${value}`, value);
        console.log({ value });
        console.error(value, value);
        console.error(JSON.stringify({ level: value, message: value }));
      },
      {
        event: { request: { url: value, headers: { cookie: value, 'cf-connecting-ip': value } }, cron: value },
        scriptName: value,
        scriptVersion: { id: value, tag: value, message: value },
        entrypoint: value,
        durableObjectId: value,
        outcome: value,
        exceptions: [{ timestamp: 1, name: value, message: value, stack: value }],
      },
    );
    assert.ok(lines.length > 10, 'the lines are sent');
    // The values themselves: in the JSON a quote has a sign before it, and a text with one would not be found.
    const texts = lines.flatMap((line) => Object.entries(line).flat().map(String));
    for (const word of looked) for (const text of texts) if (text.includes(word)) seen.push(`${name}: ${word}: ${text}`);
  }
  assert.deepEqual([...new Set(seen)], []);
});
