import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LINES_PER_MINUTE, shareOfLog } from '../src/log-share.ts';

test('a workspace writes its share of lines in a minute, and one line says how many were left out', () => {
  const lines: string[] = [];
  let at = 1_000;
  const to = (line: string) => void lines.push(line);
  const log = (workspaceId: string) => shareOfLog(workspaceId, to, () => at);
  for (let i = 0; i < LINES_PER_MINUTE + 40; i++) log('ws-share-1')(`a ${i}`);
  assert.equal(lines.length, LINES_PER_MINUTE + 1);
  assert.match(lines.at(-1)!, /ws-share-1: too many lines/);
  // Another workspace has its own.
  log('ws-share-2')('b');
  assert.equal(lines.at(-1), 'b');
  at += 60_000;
  log('ws-share-1')('c');
  assert.deepEqual(lines.slice(-2), ['outbound ws-share-1: 40 more lines were left out in a minute', 'c']);
});
