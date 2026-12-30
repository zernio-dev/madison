import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { lineReader, type TailItem } from '../src/log-sender/lines.ts';
import { sendLines } from '../src/log-sender/send.ts';

// The whole path with the real list of texts: scripts/cloud/log-words.test.mjs.
const WORDS = {
  texts: [
    ['Agent job started'],
    ['Agent job stored'],
    ['daily-review'],
    ['PAGE STAFF: workspace ', ': ', ': ', ' of ', ' ', ' (', '%, ', ', ', ' UTC). Estimated cost for us: $', ' today, $', ' this month.'],
    ['high use'],
    ['Routines failed'],
  ],
  names: ['OwnError'],
  routes: ['/api/brain'],
};
const read = lineReader(WORDS);
const WORKSPACE = `w${'0a'.repeat(12)}`;
const NOW = 1_798_000_000_000;
const item = (more: Partial<TailItem> = {}): TailItem => ({
  event: null,
  eventTimestamp: NOW,
  scriptName: 'madison-scheduler',
  outcome: 'ok',
  logs: [],
  exceptions: [],
  ...more,
});
const log = (message: unknown, level = 'log') => ({ timestamp: NOW, level, message: [message] });
const json = (level: string, message: string, more = {}) => log(JSON.stringify({ level, message, ...more }));
const DESTINATION = { LOG_DESTINATION_URL: 'https://logs.example/in', LOG_DESTINATION_TOKEN: 'fake-token-value' };

/** A destination that gives these answers in turn, and what it was asked. */
function answers(...given: (number | Error)[]) {
  const asked: { url: string; init: RequestInit }[] = [];
  const said: string[] = [];
  const options = {
    fetchImpl: (async (url: string, init: RequestInit) => {
      asked.push({ url, init });
      const answer = given.length > 1 ? given.shift()! : given[0]!;
      if (answer instanceof Error) throw answer;
      return new Response(null, { status: answer, headers: answer === 302 ? { location: 'https://other.example/' } : {} });
    }) as typeof fetch,
    log: (line: string) => void said.push(line),
    wait: async () => {},
  };
  return { asked, said, options };
}
const LINES = read([item({ logs: [json('ERROR', 'Routines failed')] })]);

test('a staff line keeps its text and its workspace, without the numbers', () => {
  const line = `PAGE STAFF: workspace ${WORKSPACE}: high use: 1,000 of 10,000 model tokens in a day (10%, modelTokensPerDay, 2026-12-30 UTC). Estimated cost for us: $1.00 today, $2.00 this month.`;
  const [sent] = read([item({ logs: [json('ERROR', line)] })]);
  assert.equal(sent!.staff, true);
  assert.equal(sent!.level, 'error');
  assert.equal(sent!.workspaceId, WORKSPACE);
  assert.match(sent!.kind, /^PAGE STAFF: workspace …: high use: …/);
  assert.doesNotMatch(sent!.kind, /\d/);
});

test('a staff line that no list knows is still a staff line', () => {
  const [sent] = read([item({ logs: [log('PAGE STAFF: a new text of Lola')] })]);
  assert.deepEqual([sent!.staff, sent!.level, sent!.kind], [true, 'error', '…']);
});

test('what started the run, its version, and that lines are missing', () => {
  const version = '01234567-89ab-cdef-0123-456789abcdef';
  const run = { scriptVersion: { id: version }, truncated: true, logs: [json('ERROR', 'Routines failed')] };
  const triggers = [
    { cron: '0 * * * *', scheduledTime: 1 },
    { queue: 'q' },
    { rpcMethod: 'x' },
    { scheduledTime: 1 },
    { request: {} },
    null,
  ];
  const sent = read(triggers.map((event) => item({ ...run, event })));
  assert.deepEqual(
    sent.map(({ trigger }) => trigger),
    ['cron', 'queue', 'rpc', 'alarm', 'request', 'other'],
  );
  assert.deepEqual([sent[0]!.version, sent[0]!.cut, sent[0]!.timestamp], [version, true, new Date(NOW).toISOString()]);
});

test('an error that nobody caught, and a run that the platform stopped', () => {
  const exceptions = [{ timestamp: NOW, name: 'OwnError', message: 'the boots of Lola' }];
  const sent = read([item({ outcome: 'exception', exceptions }), item({ outcome: 'exceededMemory' }), item({ outcome: 'canceled' })]);
  assert.deepEqual(
    sent.map(({ level, kind }) => [level, kind]),
    [
      ['error', 'not caught: OwnError: …'],
      ['error', 'the run ended: exceededMemory'],
    ],
  );
});

test('a line of a normal day stays, and one that an alert needs goes', () => {
  const logs = [
    json('INFO', 'Kill switch off'),
    json('INFO', 'Agent job started', { kind: 'daily-review', jobId: 'c3'.repeat(12) }),
    json('INFO', 'Agent job stored', { kind: 'daily-review', jobId: 'c3'.repeat(12) }),
    log('GET / 200'),
  ];
  assert.deepEqual(
    read([item({ logs })]).map(({ kind, jobKind }) => [kind, jobKind]),
    [
      ['Agent job started', 'daily-review'],
      ['Agent job stored', 'daily-review'],
    ],
  );
});

test('the lines go as one JSON list, with the token in the header only', async () => {
  const { asked, said, options } = answers(200);
  await sendLines(LINES, DESTINATION, options);
  assert.equal(asked.length, 1);
  const { url, init } = asked[0]!;
  assert.equal(url, DESTINATION.LOG_DESTINATION_URL);
  assert.equal(init.redirect, 'manual');
  assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fake-token-value');
  assert.doesNotMatch(String(init.body), /fake-token-value/);
  assert.deepEqual(JSON.parse(String(init.body)), JSON.parse(JSON.stringify(LINES)));
  assert.deepEqual(said, []);
});

test('no line, no request', async () => {
  const { asked, options } = answers(200);
  await sendLines([], DESTINATION, options);
  assert.equal(asked.length, 0);
});

test('without a right setting nothing is sent', async () => {
  for (const url of [undefined, '', 'no address', 'http://logs.example/in', 'https://a:b@logs.example/in']) {
    const { asked, options } = answers(200);
    await sendLines(LINES, { ...DESTINATION, LOG_DESTINATION_URL: url }, options);
    assert.equal(asked.length, 0, String(url));
  }
  const { asked, options } = answers(200);
  await sendLines(LINES, { ...DESTINATION, LOG_DESTINATION_TOKEN: undefined }, options);
  assert.equal(asked.length, 0);
});

test('a destination that is down is asked twice, a refusal once, and neither is an error', async () => {
  for (const [answer, times] of [
    [503, 2],
    [429, 2],
    [new TypeError('fetch failed'), 2],
    [403, 1],
    [400, 1],
    [302, 1],
  ] as const) {
    const { asked, said, options } = answers(answer);
    await sendLines(LINES, DESTINATION, options);
    assert.equal(asked.length, times, String(answer));
    assert.equal(said.length, 1);
    assert.doesNotMatch(said[0]!, /fake-token-value|logs\.example|Routines/);
  }
  const again = answers(503, 200);
  await sendLines(LINES, DESTINATION, again.options);
  assert.deepEqual([again.asked.length, again.said], [2, []]);
});

test('each request ends after five seconds', async (t) => {
  const limits: number[] = [];
  const { signal } = new AbortController();
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    limits.push(ms);
    return signal;
  });
  const { asked, options } = answers(503);
  await sendLines(LINES, DESTINATION, options);
  assert.deepEqual(limits, [5_000, 5_000]);
  assert.ok(asked.every(({ init }) => init.signal === signal));
});

test('a number or a word of a person is no error id and no code', () => {
  const kinds = ['error 34600111222 could not be delivered', 'error 12345678 was the order'].map((line) => {
    const [sent] = read([item({ logs: [log(line, 'error')] })]);
    return [sent!.errorId, sent!.kind];
  });
  assert.deepEqual(kinds, [
    [undefined, '…'],
    [undefined, '…'],
  ]);
  for (const sign of ['EMILY', '90210', '34600']) {
    const [sent] = read([item({ logs: [log(`TypeError ${sign}: Routines failed`, 'error')] })]);
    assert.equal(sent!.kind, 'TypeError …: Routines failed');
  }
});

test('many lines go in parts', async () => {
  const { asked, options } = answers(200);
  await sendLines(
    Array.from({ length: 1_001 }, () => LINES[0]!),
    DESTINATION,
    options,
  );
  assert.deepEqual(
    asked.map(({ init }) => JSON.parse(String(init.body)).length),
    [500, 500, 1],
  );
});

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SENDER = 'infra/worker/src/log-sender/';

test('nothing that a self-hosted Madison runs knows the log sender', () => {
  const found: string[] = [];
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.next', '.git', 'e2e'].includes(entry.name)) continue;
      const path = join(folder, entry.name);
      const name = relative(ROOT, path);
      if (entry.isDirectory()) {
        if (`${name}/` !== SENDER) walk(path);
      } else if (
        /\.([cm]?[jt]sx?|jsonc?|ya?ml|sh|service)$|(^|\/)(Dockerfile|\.env\.example)[^/]*$/.test(entry.name) &&
        !/\.test\.[cm]?tsx?$/.test(entry.name)
      ) {
        if (statSync(path).size < 2_000_000 && /log-sender|LOG_DESTINATION|tail_consumers/.test(readFileSync(path, 'utf8')))
          found.push(name);
      }
    }
  };
  for (const folder of ['apps', 'packages', 'infra', 'docs', 'defaults'].filter((one) => readdirSync(ROOT).includes(one)))
    walk(join(ROOT, folder));
  // The sender's own config, and the two lists that type-check it.
  const own = ['infra/worker/tsconfig.json', 'infra/worker/tsconfig.worker.json', 'infra/worker/wrangler.log-sender.jsonc'];
  assert.deepEqual(found.sort(), own);
});
