// The version of pnpm is written where a build cannot read package.json: the images, an install command of a host and the
// notes. "packageManager" in package.json is the source; this test fails when a file names another version. It looks in every
// file that git tracks, so a file that the public repository does not have is simply not there.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '../..');
const wanted = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).packageManager.match(/^pnpm@(\d+\.\d+\.\d+)$/)?.[1];

test('package.json names an exact version of pnpm', () => {
  assert.ok(wanted, 'packageManager must be pnpm@<major>.<minor>.<patch>');
});

test('every other place that names a version of pnpm names the same one', () => {
  // Not the lock files (they name pnpm as data) and not this file.
  const lines = execFileSync(
    'git',
    [
      'grep',
      '-I',
      '-n',
      '-o',
      '-E',
      'pnpm@[0-9]+\\.[0-9]+\\.[0-9]+',
      '--',
      '.',
      ':!*pnpm-lock.yaml',
      ':!scripts/checks/pnpm-version.test.mjs',
    ],
    { cwd: root, encoding: 'utf8' },
  )
    .trim()
    .split('\n');
  const found = lines.map((line) => ({ place: line.split(':').slice(0, 2).join(':'), version: line.split('pnpm@')[1] }));
  assert.deepEqual(
    found.filter((one) => one.version !== wanted),
    [],
    `these name another pnpm than package.json (${wanted})`,
  );
  // The two stages of the Dockerfile install it: if they no longer name it, the images use some other pnpm.
  assert.ok(
    found.filter((one) => one.place.startsWith('Dockerfile:')).length >= 2,
    'the Dockerfile should name pnpm in both stages that install',
  );
});
