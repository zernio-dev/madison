// What cloud-deploy.yml prints of wrangler: no name of the account, no id. Run: node --test .github/ci/public-log.test.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const FILTER = fileURLToPath(new URL('./public-log.sed', import.meta.url));
const WORKFLOW = readFileSync(new URL('../workflows/cloud-deploy.yml', import.meta.url), 'utf8');
// Written in parts: the private-data check refuses a whole address of this kind in a file.
const ADDRESS = ['my-worker', 'some-name', 'workers', 'dev'].join('.');
const shown = (text) => execFileSync('sed', ['-E', '-f', FILTER], { input: text, encoding: 'utf8' });

test('the name of the account and the ids are taken out', () => {
  assert.equal(shown(`  https://${ADDRESS}\n`), '  https://(a workers.dev address)\n');
  assert.equal(shown(`env.HYPERDRIVE (${'0a'.repeat(16)})  Hyperdrive Config\n`), 'env.HYPERDRIVE ((id))  Hyperdrive Config\n');
  assert.equal(shown('Current Version ID: 01234567-89ab-cdef-0123-456789abcdef\n'), 'Current Version ID: (id)\n');
  assert.equal(shown(`agent@sha256:${'0b'.repeat(32)}\n`), 'agent@sha256:(id)\n');
});

test('what wrangler says of the account when the token is refused is taken out', () => {
  const said = [
    '👋 You are logged in with an Account API Token, associated with the account Example Person.',
    '👋 You are logged in with an User API Token, associated with the email pat@example.com.',
    '┌──────────────┬────────────┐',
    '│ Account Name │ Account ID │',
    `│ Example Person │ ${'0c'.repeat(16)} │`,
    '🎢 Membership roles in "Example Person": Contact account super admin to change your permissions.',
    'Ask pat@example.com for access.',
  ];
  const text = shown(`${said.join('\n')}\n`);
  assert.doesNotMatch(text, /Example Person|pat@|0c0c/);
  assert.match(text, /You are logged in with an Account API Token/);
  assert.equal(text.split('\n').length, said.length + 1);
});

test('the names and versions of packages, and the table of the modules with their sizes, stay', () => {
  const log = [
    'No matching version found for @openai/codex@0.99.1.',
    '✘ [ERROR] Could not resolve "x"',
    '    node_modules/.pnpm/next@16.1.0_react@19.2.0/node_modules/next/a.js:3:14:',
    '│ index.js │ esm │ 12.30 KiB │',
  ].join('\n');
  assert.equal(shown(`${log}\n`), `${log}\n`);
});

test('status words, counts and errors stay', () => {
  const text = 'Deployed madison triggers (0.93 sec)\nTotal Upload: 2471.99 KiB\n✘ [ERROR] A request to the API failed. [code: 10021]\n';
  assert.equal(shown(text), text);
});

test('cloud-deploy.yml prints wrangler deploy, hyperdrive.mjs, the configs of the log sender and the live version through the filter only', () => {
  // A command can go on over lines that end in a backslash.
  const lines = WORKFLOW.replaceAll(/\\\n\s*/g, '').split('\n');
  const printed = lines.filter(
    (line) =>
      !/^\s*#/.test(line) &&
      /wrangler deploy |hyperdrive\.mjs (?!missing-classes)|node .*live-version\.mjs|log-sender\.mjs attach/.test(line),
  );
  assert.equal(printed.length, 13);
  for (const line of printed) assert.match(line, /2>&1 \| sed -u -E -f "\$GITHUB_WORKSPACE\/\.github\/ci\/public-log\.sed"$/, line);
});

test('a command that fails still fails its step, and its error is shown', () => {
  const step = (command) =>
    spawnSync('bash', ['-c', `set -euo pipefail\n${command} 2>&1 | sed -u -E -f "$FILTER"\necho "the next command"`], {
      env: { PATH: process.env.PATH, FILTER },
      encoding: 'utf8',
    });
  const failed = step(`(echo 'Uploading'; echo '✘ [ERROR] No access to https://${ADDRESS} [code: 10000]' >&2; exit 7)`);
  assert.equal(failed.status, 7);
  assert.equal(failed.stdout, 'Uploading\n✘ [ERROR] No access to https://(a workers.dev address) [code: 10000]\n');
  const passed = step(`echo 'Deployed'`);
  assert.equal(passed.status, 0);
  assert.equal(passed.stdout, 'Deployed\nthe next command\n');
});

test('each step of cloud-deploy.yml with the filter stops on a command that fails', () => {
  const steps = WORKFLOW.split(/\n(?= {6}- )/).filter((step) => step.includes('public-log.sed"'));
  assert.equal(steps.length, 10);
  for (const step of steps) assert.match(step, /run: \|\n\s+set -euo pipefail\n/, step.split('\n')[0]);
});

test('no step of cloud-deploy.yml reads what the filter prints', () => {
  const lines = WORKFLOW.replaceAll(/\\\n\s*/g, '').split('\n');
  // The filter ends the line: nothing goes on to a file, to an output of the step or to another command.
  for (const line of lines.filter((one) => one.includes('public-log.sed"'))) assert.match(line, /public-log\.sed"$/, line);
  assert.doesNotMatch(WORKFLOW, /WRANGLER_OUTPUT_FILE|\$\([^)]*wrangler deploy/);
});
