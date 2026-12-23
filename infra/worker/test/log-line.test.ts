import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FAKE_SECRETS } from '@madison/errors/leaks';

import { alertLine, logLine } from '../src/log-line.ts';

test('a line of the log has no key, no email and no value of a query', (t) => {
  const lines: string[] = [];
  t.mock.method(console, 'log', (line: string) => lines.push(line));
  t.mock.method(console, 'error', (line: string) => lines.push(line));
  logLine(`workspace ws-1: run r1 failed: ${FAKE_SECRETS.providerKey} of ann@example.com`);
  alertLine('keys ws-1: Failed query: select 1\nparams: a private message');
  logLine(`error ABCD2345 ${'x '.repeat(1_900)}<- the cause`);
  assert.match(lines[2]!, /<- the cause$/, 'a long line keeps its end');
  assert.equal(lines.length, 3);
  assert.match(lines[0]!, /^workspace ws-1: run r1 failed: /);
  assert.ok(!lines[0]!.includes(FAKE_SECRETS.providerKey) && !lines[0]!.includes('ann@'), lines[0]);
  assert.equal(lines[1], 'keys ws-1: Failed query: select 1');
});
