import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { CHAT_FOLDER, CHAT_PARTS, PARTS, partsFor, problems, specFiles } from './parts.mjs';

test('each spec of e2e/tests is in one part, and in one only', () => {
  assert.ok(specFiles().length > 20);
  assert.deepEqual(problems(PARTS, specFiles()), []);
});

test('each spec of e2e/cloud-chat is in one part, and in one only', () => {
  assert.ok(specFiles(CHAT_FOLDER).length > 3);
  assert.deepEqual(problems(CHAT_PARTS, specFiles(CHAT_FOLDER)), []);
});

test('a spec in no part, one in two parts, and a name with no file are each a problem', () => {
  const parts = { one: ['a.spec.ts', 'b.spec.ts'], two: ['b.spec.ts', 'gone.spec.ts'] };
  assert.deepEqual(problems(parts, ['a.spec.ts', 'b.spec.ts', 'new.spec.ts']), [
    'b.spec.ts is 2 times in e2e/parts.mjs: it must be there once',
    'gone.spec.ts is in e2e/parts.mjs, and there is no such file',
    'new.spec.ts is in no part: add it to one in e2e/parts.mjs',
  ]);
});

test('a spec in a folder of e2e/tests is seen too', () => {
  const folder = mkdtempSync(join(tmpdir(), 'madison-parts-'));
  mkdirSync(join(folder, 'more'));
  writeFileSync(join(folder, 'more/20-new.spec.ts'), '');
  assert.deepEqual(problems({}, specFiles(folder)), ['more/20-new.spec.ts is in no part: add it to one in e2e/parts.mjs']);
});

test('09-setup-side, which ends with the stack down, is the last file of its part', () => {
  const [part] = partsFor(PARTS, '09-setup-side.spec.ts');
  assert.equal([...PARTS[part]].sort().at(-1), '09-setup-side.spec.ts');
});

test('a run of one file starts its part only', () => {
  assert.deepEqual(partsFor(PARTS), Object.keys(PARTS));
  // e2e/test-screens downloads the artifact `screens`: e2e.yml gives that name to the part `screens`.
  assert.deepEqual(partsFor(PARTS, '08-screens.spec.ts'), ['screens']);
  assert.throws(() => partsFor(PARTS, 'no-such.spec.ts'), /not a file of e2e\/tests/);
});
