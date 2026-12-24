import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import Ran, { filesWithNoTest } from './lib/ran.mjs';
import { CHAT_FOLDER, CHAT_PARTS, PARTS, partsFor, problems, specFiles } from './parts.mjs';

const ROOT = resolve(import.meta.dirname, '..');

test('each spec of e2e/tests is in one part, and in one only', () => {
  assert.ok(specFiles().length > 20);
  assert.deepEqual(problems(PARTS, specFiles()), []);
});

test('each spec of e2e/cloud-chat is in one part, and in one only', () => {
  assert.ok(specFiles(CHAT_FOLDER).length > 3);
  assert.deepEqual(problems(CHAT_PARTS, specFiles(CHAT_FOLDER)), []);
});

test('in a part of the cloud chats, no person is in two specs: the specs share one database', () => {
  for (const [part, files] of Object.entries(CHAT_PARTS)) {
    const people = files.flatMap((file) => {
      const text = readFileSync(new URL(file, CHAT_FOLDER), 'utf8');
      return [...new Set([...text.matchAll(/\bsub: '([^']+)'/g)].map(([, sub]) => sub))];
    });
    assert.ok(people.length > 0);
    assert.deepEqual(
      people.filter((sub, at) => people.indexOf(sub) !== at),
      [],
      `${part}: move one of the specs to another part, or give it another person`,
    );
  }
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

test('the spec that builds the images in a second folder is in the part that builds them itself', () => {
  assert.deepEqual(partsFor(PARTS, '08-install-in-browser.spec.ts'), ['set-up']);
  const workflow = readFileSync(resolve(ROOT, '.github/workflows/e2e.yml'), 'utf8');
  const shared = "needs.parts.outputs.images == 'true' && matrix.part != 'set-up'";
  // The download of the shared images, and the choice between them and a build.
  assert.equal(workflow.split(shared).length - 1, 2);
});

test('a run of one file starts its part only', () => {
  assert.deepEqual(partsFor(PARTS), Object.keys(PARTS));
  // e2e/test-screens downloads the artifact `screens`: e2e.yml gives that name to the part `screens`.
  assert.deepEqual(partsFor(PARTS, '08-screens.spec.ts'), ['screens']);
  assert.throws(() => partsFor(PARTS, 'no-such.spec.ts'), /not a file of e2e\/tests/);
});

test('the route with which the browser suite runs a job is in that suite only: no Worker that is deployed has it', () => {
  const has = (file) => readFileSync(resolve(ROOT, file), 'utf8').includes('__e2e');
  assert.ok(has('e2e/cloud-chat/configs.mjs'), 'the suite writes the entry with that route');
  for (const folder of ['apps/web', 'apps/scheduler', 'infra', 'packages']) {
    const files = readdirSync(resolve(ROOT, folder), { recursive: true, encoding: 'utf8' }).filter(
      (file) => /\.(ts|tsx|mts|js|mjs|json|jsonc)$/.test(file) && !/(^|\/)(node_modules|dist|\.next|\.wrangler)\//.test(file),
    );
    assert.ok(files.length > 0);
    const found = files.map((file) => `${folder}/${file}`).filter(has);
    assert.deepEqual(found, []);
  }
});

const ranTest = (file, ...statuses) => ({
  titlePath: () => ['', 'chromium', file, 'a test'],
  results: statuses.map((status) => ({ status })),
});

test('a file of a part that ran no test is found: gone, never started, or every test skipped', () => {
  const tests = [ranTest('a.spec.ts', 'skipped'), ranTest('a.spec.ts', 'passed'), ranTest('b.spec.ts', 'skipped'), ranTest('c.spec.ts')];
  assert.deepEqual(filesWithNoTest(['a.spec.ts', 'b.spec.ts', 'c.spec.ts', 'd.spec.ts'], tests), ['b.spec.ts', 'c.spec.ts', 'd.spec.ts']);
});

test('such a file makes the run red, and a part whose files all ran stays as it is', () => {
  const end = (tests) => {
    const ran = new Ran({ files: ['a.spec.ts'] });
    ran.onBegin({}, { allTests: () => tests });
    return ran.onEnd();
  };
  assert.deepEqual(end([]), { status: 'failed' });
  assert.equal(end([ranTest('a.spec.ts', 'passed')]), undefined);
});
