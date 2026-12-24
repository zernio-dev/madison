import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { jobsOfParts, partIn, sumOf, TEST_PARTS } from './test-parts.mjs';

const SCRIPT = fileURLToPath(new URL('test-parts.mjs', import.meta.url));
const say = (part, ran, files, { all = 9, skipped = 0, area = 'web' } = {}) =>
  `part ${part} of ${area}: ${ran} tests ran, ${skipped} skipped, in ${files} of ${all} files`;
const GREEN = [say(1, 5, 3), say(2, 7, 3), say(3, 1, 3)];

test('the parts together give one number for the area', () => {
  assert.deepEqual(sumOf('web', GREEN.map(partIn)), { line: 'area web: 13 tests ran, 0 skipped', problems: [] });
  assert.deepEqual(partIn(`more\n${GREEN[1]}\nmore`), { area: 'web', part: 2, ran: 7, skipped: 0, files: 3, all: 9 });
  assert.equal(partIn('area web: 13 tests ran, 0 skipped'), null);
});

test('the sum is red when a part is missing, is there twice, ran no test, skipped one or left out a file', () => {
  const problems = (...said) => sumOf('web', said.map(partIn)).problems.join('\n');
  // A part that was cancelled or red says nothing.
  assert.match(problems(GREEN[0], '', GREEN[2]), /part 2 of web did not run/);
  assert.match(problems(), /part 1 of web did not run[^]*web ran no test/);
  assert.match(problems(...GREEN, GREEN[0]), /part 1 of web ran 2 times/);
  assert.match(problems(GREEN[0], say(2, 0, 3), GREEN[2]), /part 2 of web ran no test/);
  assert.match(problems(GREEN[0], say(2, 6, 3, { skipped: 1 }), GREEN[2]), /web skipped 1 tests/);
  assert.match(problems(GREEN[0], say(2, 7, 2), GREEN[2]), /ran 8 test files, and there are 9/);
  assert.match(problems(GREEN[0], say(2, 7, 3, { all: 10 }), GREEN[2]), /ran 9 test files, and there are 10/);
  assert.match(problems(GREEN[0], say(2, 7, 3, { area: 'core' }), GREEN[2]), /part 2 of web did not run/);
});

test('a part takes its share, and says its line to the last job only when it is green', () => {
  const dir = mkdtempSync(join(tmpdir(), 'test-parts-'));
  const outputs = join(dir, 'outputs.txt');
  try {
    mkdirSync(join(dir, 'apps/web/libs'), { recursive: true });
    for (const file of ['a.test.ts', 'libs/b.test.tsx', 'libs/c.ts']) writeFileSync(join(dir, 'apps/web', file), '\n');
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['add', '-A'], { cwd: dir });
    // In place of vitest: says which share it got, and then what vitest says.
    const run = (part, { tests = '4 passed (4)', status = 0 } = {}) => {
      writeFileSync(outputs, '');
      const program = `console.log(process.argv.at(-1) + '\\n Test Files  1 passed (1)\\n      Tests  ${tests}'); process.exitCode = ${status}`;
      const { status: code, stdout } = spawnSync(process.execPath, [SCRIPT, 'web', part, process.execPath, '-e', program, '--'], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, GITHUB_OUTPUT: outputs },
      });
      return { code, stdout, said: readFileSync(outputs, 'utf8') };
    };
    const green = run('2');
    const line = 'part 2 of web: 4 tests ran, 0 skipped, in 1 of 2 files';
    assert.equal(green.code, 0);
    assert.match(green.stdout, /^--shard=2\/3$/m);
    assert.ok(green.stdout.endsWith(`${line}\n`), green.stdout);
    assert.equal(green.said, `part-2=${line}\n`);
    for (const [wrong, code] of [
      [{ status: 7 }, 7],
      [{ tests: '0 passed (0)' }, 1],
      [{ tests: '3 passed | 1 skipped (4)' }, 1],
    ]) {
      const red = run('2', wrong);
      assert.deepEqual([red.code, red.said], [code, ''], JSON.stringify(wrong));
    }
    for (const part of ['0', '4', 'x']) assert.notEqual(run(part).code, 0, part);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--sum reads the outputs of the parts, and its last line is the number of the area', () => {
  const sum = (said) => {
    const { status, stdout } = spawnSync(process.execPath, [SCRIPT, '--sum', 'web'], {
      encoding: 'utf8',
      env: { ...process.env, PARTS: said },
    });
    return { status, stdout };
  };
  const green = sum(JSON.stringify({ 'part-1': GREEN[0], 'part-2': GREEN[1], 'part-3': GREEN[2] }));
  assert.equal(green.status, 0);
  assert.ok(green.stdout.endsWith('\narea web: 13 tests ran, 0 skipped\n'), green.stdout);
  for (const said of [JSON.stringify({ 'part-1': GREEN[0], 'part-3': GREEN[2] }), '{}', '']) {
    const red = sum(said);
    assert.equal(red.status, 1, said);
    assert.doesNotMatch(red.stdout, /^area web/m);
  }
});

// The parts are written by hand in ci.yml: one that is not there would run nowhere.
test('ci.yml has each part, gives the line of each one to `check`, and `check` sums them', () => {
  const text = readFileSync(new URL('../workflows/ci.yml', import.meta.url), 'utf8');
  const jobText = (name) => text.slice(text.indexOf(`\n  ${name}:\n`) + 1).split(/\n {2}(?=[\w-]+:\n)/)[0];
  for (const [area, { parts }] of Object.entries(TEST_PARTS)) {
    const numbers = Array.from({ length: parts }, (_, index) => index + 1);
    const job = jobText(area);
    assert.ok(job.includes(`\n        part: [${numbers.join(', ')}]\n`), `${area}: matrix`);
    assert.deepEqual(
      [...job.matchAll(/^ {6}part-(\d+): \$\{\{ steps\.test\.outputs\.part-\1 \}\}$/gm)].map((match) => Number(match[1])),
      numbers,
    );
    assert.match(job, new RegExp(`\\n {8}id: test\\n[^]*node \\.github/ci/test-parts\\.mjs ${area} "\\$PART" `));
    assert.doesNotMatch(job, /continue-on-error/);
    const check = jobText('check');
    assert.ok(check.includes(`PARTS: \${{ toJSON(needs.${area}.outputs) }}`), `${area}: check`);
    assert.ok(check.includes(`run: node .github/ci/test-parts.mjs --sum ${area}\n`), `${area}: --sum`);
    assert.deepEqual(
      jobsOfParts(area),
      numbers.map((number) => `${area} (${number})`),
    );
  }
});
