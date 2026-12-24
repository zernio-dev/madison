import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const folder = mkdtempSync(join(tmpdir(), 'get-agents-'));
after(() => rmSync(folder, { recursive: true, force: true }));
// As in the images: each script with its pin next to it.
for (const file of [
  'docker/codex.json',
  'docker/gemini-cli.json',
  'docker/claude-code.json',
  'docker/get-codex.mjs',
  'docker/get-gemini-cli.mjs',
  'sandbox/get-claude-code.mjs',
])
  copyFileSync(fileURLToPath(new URL(`../../infra/${file}`, import.meta.url)), join(folder, basename(file)));

/** Runs the script with a server that gives these answers, one after the other (the last one again and again), and with no real wait. */
function run(script, args, answers) {
  const fake = join(folder, 'fake.mjs');
  writeFileSync(
    fake,
    `const answers = ${JSON.stringify(answers)};
globalThis.fetch = async (url) => {
  const answer = answers.length > 1 ? answers.shift() : answers[0];
  console.log('asked', url);
  if (answer === 'broken') throw new TypeError('fetch failed');
  return new Response('not the program', { status: answer });
};
globalThis.setTimeout = (done, wait) => { console.log('waits', wait); queueMicrotask(done); };`,
  );
  const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', fake, join(folder, script), ...args], { encoding: 'utf8' });
  return {
    status,
    stderr,
    asked: stdout.match(/^asked/gm)?.length,
    waits: [...stdout.matchAll(/^waits (\d+)/gm)].map((match) => Number(match[1])),
  };
}

for (const [script, args] of [
  ['get-codex.mjs', ['amd64', join(folder, 'codex')]],
  ['get-gemini-cli.mjs', [join(folder, 'gemini')]],
  ['get-claude-code.mjs', [join(folder, 'claude')]],
]) {
  test(`${script}: a busy server or a broken connection gets three more tries, and the file is still checked`, () => {
    const busy = run(script, args, [429, 'broken', 503, 200]);
    assert.notEqual(busy.status, 0);
    assert.match(busy.stderr, /checksum/);
    assert.equal(busy.asked, 4);
    assert.deepEqual(busy.waits, [5000, 20000, 60000]);

    const down = run(script, args, [429]);
    assert.notEqual(down.status, 0);
    assert.match(down.stderr, /the server answered 429\n/);
    assert.equal(down.asked, 4);
  });

  test(`${script}: a file that is not there stops at once, and so does a wrong file`, () => {
    for (const answer of [404, 403, 200]) {
      const result = run(script, args, [answer]);
      assert.notEqual(result.status, 0);
      assert.equal(result.asked, 1, String(answer));
    }
  });
}
