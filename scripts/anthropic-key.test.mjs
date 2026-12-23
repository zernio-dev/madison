/**
 * The rule for the form of an Anthropic API key is in packages/errors/src/anthropic-key.ts. The CLI package, scripts/setup and
 * scripts/install.sh cannot import it and have a copy. This runs all of them on the same texts.
 *
 *   node --test scripts/anthropic-key.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { readSecrets } from '../apps/cli/src/agent.mjs';
import { anthropicKeyProblem } from '../packages/errors/src/anthropic-key.ts';

// In parts, so that the secret scan does not take a made-up key for a real one.
const PREFIX = ['sk', 'ant'].join('-');
const BODY = 'made-up_KEY-0123456789';
const ofLength = (length) => `${PREFIX}-`.padEnd(length, 'x');

const GOOD = [
  ...['api03', 'usr', 'usr01', 'svc', 'a-new-kind'].map((kind) => `${PREFIX}-${kind}-${BODY}`),
  `${PREFIX}-${BODY}`,
  ofLength(20),
];
const BAD = {
  'subscription-token': [`${PREFIX}-oat01-${BODY}`, `${PREFIX}-oat`],
  'admin-key': [`${PREFIX}-admin01-${BODY}`],
  'not-a-key': [
    `${PREFIX}-usr-${BODY}.`,
    `${PREFIX}-usr-${BODY}"`,
    `${PREFIX}-usr-é${BODY}`,
    `${PREFIX}-usr`,
    ofLength(19),
    `sk-proj-${BODY}`,
    `x${PREFIX}-usr-${BODY}`,
  ],
};
/** Too long for the CLI to read from a file, which has a limit of its own: for the rule itself and the shell only. */
const LENGTHS = [
  [610, true],
  [611, false],
];
const SAID = { 'subscription-token': /token of a Claude subscription/, 'admin-key': /Admin API key/, 'not-a-key': /starts with sk-ant-,/ };

const text = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
/** The two functions of a shell script, as they are in it. */
const functionsOf = (path) =>
  ['api_key_ok', 'api_key_problem']
    .map((name) => new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}$`, 'm').exec(text(path))?.[0] ?? assert.fail(`${path} has no ${name}`))
    .join('\n');

const SHELLS = [
  ['scripts/setup', 'bash', functionsOf('./setup')],
  ['scripts/install.sh', 'sh', functionsOf('./install.sh')],
];
/** Null for a key; else what the script says of it. */
function askShell([, shell, functions], value) {
  const script = `${functions}\nif api_key_ok "$1"; then echo ok; else api_key_problem "$1"; fi`;
  const { status, stdout, stderr } = spawnSync(shell, ['-c', script, shell, value], { encoding: 'utf8' });
  assert.equal(status, 0, stderr);
  return stdout.trim() === 'ok' ? null : stdout.trim();
}

function askCli(value) {
  const folder = mkdtempSync(join(tmpdir(), 'anthropic-key-'));
  try {
    const file = join(folder, 'key.txt');
    writeFileSync(file, `${value}\n`);
    assert.equal(readSecrets({ claudeApiKeyFile: file }, {}).claudeApiKey, value);
    return null;
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error;
    return error.message;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test('every copy takes the same Anthropic API keys', () => {
  for (const key of GOOD) {
    assert.equal(anthropicKeyProblem(key), null, key);
    assert.equal(askCli(key), null, `the CLI: ${key}`);
    for (const shell of SHELLS) assert.equal(askShell(shell, key), null, `${shell[0]}: ${key}`);
  }
});

test('every copy refuses the same texts, says the same kind of problem, and does not repeat the text', () => {
  for (const [problem, values] of Object.entries(BAD))
    for (const value of values) {
      assert.equal(anthropicKeyProblem(value), problem, value);
      for (const said of [askCli(value), ...SHELLS.map((shell) => askShell(shell, value))]) {
        assert.ok(said, value);
        assert.ok(!said.includes(BODY), said);
      }
      for (const shell of SHELLS) assert.match(askShell(shell, value), SAID[problem], `${shell[0]}: ${value}`);
    }
  for (const problem of ['subscription-token', 'admin-key']) assert.match(askCli(BAD[problem][0]), SAID[problem]);
});

test('the limit of the length is the same', () => {
  for (const [length, good] of LENGTHS) {
    assert.equal(anthropicKeyProblem(ofLength(length)) === null, good, `${length}`);
    for (const shell of SHELLS) assert.equal(askShell(shell, ofLength(length)) === null, good, `${shell[0]}: ${length}`);
  }
});

test('the two scripts have the same functions', () => {
  assert.equal(SHELLS[0][2], SHELLS[1][2]);
});
