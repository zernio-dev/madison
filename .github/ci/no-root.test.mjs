import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const SCRIPT = new URL('./no-root.sh', import.meta.url).pathname;
const RUNNER = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' };

/**
 * The script with made-up `sudo`, `docker` and `sysctl`, the only commands it uses, and no other folder in PATH: the real ones are never
 * started. `calls` is what `sudo` was asked.
 */
function run({ env = RUNNER, sudo = 1, docker = 1, scope = '1', left } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'no-root-'));
  const command = (name, text) => {
    writeFileSync(join(folder, name), `#!/bin/bash\n${text}\n`);
    chmodSync(join(folder, name), 0o755);
  };
  try {
    // `sudo -n true` is the check; the other call is the change.
    command('sudo', `printf '%s\\n' "$1" >> '${folder}/calls'\nif [ "$1" = "-n" ]; then exit ${sudo}; fi`);
    command('docker', `exit ${docker}`);
    command('sysctl', `echo ${scope}`);
    // The made-up `sudo` deletes nothing, so this file is still there at the check.
    if (left) writeFileSync(join(folder, left), '');
    const { status, stdout } = spawnSync('/bin/bash', [SCRIPT], { env: { ...env, PATH: folder, TMPDIR: folder }, encoding: 'utf8' });
    return { status, stdout, calls: spawnSync('/bin/cat', [join(folder, 'calls')], { encoding: 'utf8' }).stdout };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test('it goes on when neither sudo nor Docker gives root any more', () => {
  assert.deepEqual(run(), { status: 0, stdout: 'The rest of the job cannot become root\n', calls: 'bash\n-n\n' });
});

test('it stops when sudo, Docker or the memory of another program is still open', () => {
  for (const [state, said] of [
    [{ sudo: 0 }, /root with sudo/],
    [{ docker: 0 }, /still use Docker/],
    [{ scope: '0' }, /read the memory/],
    [{ left: 'dotnet-diagnostic-1234-5678-socket' }, /ask a \.NET program/],
    [{ left: 'clr-debug-pipe-1234-5678-in' }, /ask a \.NET program/],
  ]) {
    const { status, stdout } = run(state);
    assert.equal(status, 1);
    assert.match(stdout, said);
  }
});

test('on another machine it changes nothing', () => {
  for (const env of [{}, { GITHUB_ACTIONS: 'true' }, { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'self-hosted' }]) {
    const { status, calls } = run({ env });
    assert.deepEqual([status, calls], [1, '']);
  }
});

test('cloud-deploy.yml: it runs after the browser is installed and before a session opens, and nothing after it needs root', () => {
  const workflow = readFileSync(new URL('../workflows/cloud-deploy.yml', import.meta.url), 'utf8');
  const steps = workflow.slice(workflow.indexOf('\n  deploy:\n')).split(/\n(?= {6}- )/);
  const at = (text) => steps.findIndex((step) => step.includes(text));
  const own = at('run: .github/ci/no-root.sh');
  assert.ok(at("- name: Install the smoke test's browser") === own - 1 && at("- name: Open the smoke test's session") === own + 1);
  assert.match(steps[own], /\n {8}id: no-root\n/);
  for (const step of steps.slice(own + 1)) assert.doesNotMatch(step.replaceAll(/^\s*#.*$/gm, ''), /sudo|docker|--with-deps/);
});
