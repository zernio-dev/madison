import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { testsIn, wrongWith } from './count-tests.mjs';

const SCRIPT = fileURLToPath(new URL('count-tests.mjs', import.meta.url));
/** Runs a small program in place of the tests of an area. */
const run = (area, program) => {
  const { status, stdout } = spawnSync(process.execPath, [SCRIPT, area, process.execPath, '-e', program], { encoding: 'utf8' });
  return { status, stdout };
};
const says = (...lines) => `console.log(${JSON.stringify(lines.join('\n'))})`;

test('the numbers of node --test and of vitest are read, also with colours', () => {
  assert.deepEqual(testsIn('ℹ tests 12\nℹ skipped 2\nℹ todo 1\n'), { ran: 9, skipped: 3 });
  assert.deepEqual(testsIn('\u001b[2m      Tests \u001b[22m \u001b[32m7 passed\u001b[39m | 2 skipped (9)\n'), { ran: 7, skipped: 2 });
  assert.deepEqual(testsIn('nothing'), { ran: 0, skipped: 0 });
});

test('a run with tests is green, and its last line says the numbers', () => {
  const { status, stdout } = run('core', says('ℹ tests 5', 'ℹ skipped 0'));
  assert.equal(status, 0);
  assert.match(stdout, /^area core: 5 tests ran, 0 skipped$/m);
});

test('a test that skips itself is red, and so is a run with no test', () => {
  const skipped = run('core', says('ℹ tests 5', 'ℹ skipped 1'));
  assert.equal(skipped.status, 1);
  assert.match(skipped.stdout, /^::error::core skipped 1 tests, and 0 may skip/m);
  assert.equal(run('core', says('ℹ tests 0', 'ℹ skipped 0')).status, 1);
  assert.equal(run('core', says('no test at all')).status, 1);
  // Only the agent service has tests that skip themselves on GitHub, and no more than these.
  assert.equal(wrongWith('server', { ran: 1050, skipped: 3 }), null);
  assert.match(wrongWith('server', { ran: 1049, skipped: 4 }), /4 tests, and 3 may skip/);
});

test('red tests stay red with their own code, and a name that is no area stops', () => {
  assert.equal(run('core', `${says('ℹ tests 5')}; process.exit(7)`).status, 7);
  assert.notEqual(run('no-area', says('ℹ tests 5')).status, 0);
});
