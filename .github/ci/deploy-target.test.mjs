import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./deploy-target.sh', import.meta.url));
const workflow = readFileSync(new URL('../workflows/cloud-deploy.yml', import.meta.url), 'utf8');

// A repository with a commit on main and one that is not, and a clone of it, as the checkout of the job is.
const dir = mkdtempSync(path.join(tmpdir(), 'deploy-target-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=ci', '-c', 'user.email=ci@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
const origin = path.join(dir, 'origin');
const clone = path.join(dir, 'clone');
git(dir, 'init', '-q', '-b', 'main', origin);
git(origin, 'commit', '-q', '--allow-empty', '-m', 'on main');
const onMain = git(origin, 'rev-parse', 'HEAD');
git(origin, 'switch', '-q', '-c', 'side');
git(origin, 'commit', '-q', '--allow-empty', '-m', 'not on main');
const offMain = git(origin, 'rev-parse', 'HEAD');
git(dir, 'clone', '-q', origin, clone);

let runs = 0;
function target(settings) {
  const output = path.join(dir, `output-${runs++}`);
  writeFileSync(output, '');
  const run = spawnSync('bash', [script], {
    cwd: clone,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, GITHUB_SHA: onMain, PRERELEASE: 'false', SWITCH: '', ...settings },
  });
  return { status: run.status, output: readFileSync(output, 'utf8'), text: run.stdout + run.stderr };
}
function expectOutput(settings, line) {
  const run = target(settings);
  assert.deepEqual([run.status, run.output], [0, line], JSON.stringify(settings));
}
const deploys = (settings) => expectOutput(settings, 'environment=production\n');
const buildsOnly = (settings) => expectOutput(settings, 'environment=\n');

const DEV = 'zernio-dev/madison-dev';
const PUBLIC = 'zernio-dev/madison';
const MAIN = 'refs/heads/main';
const TAG = 'refs/tags/v1.2.3';

test('the dev repository deploys main, on a push and by hand', () => {
  deploys({ REPOSITORY: DEV, EVENT: 'push', REF: MAIN });
  deploys({ REPOSITORY: DEV, EVENT: 'workflow_dispatch', REF: MAIN });
});

test('the dev repository deploys nothing with its switch off', () => {
  // A slip in the value must not leave two repositories that deploy.
  for (const SWITCH of ['off', 'Off', 'OFF', 'off ', 'false', 'no']) buildsOnly({ REPOSITORY: DEV, EVENT: 'push', REF: MAIN, SWITCH });
  deploys({ REPOSITORY: DEV, EVENT: 'push', REF: MAIN, SWITCH: 'on' });
  buildsOnly({ REPOSITORY: DEV, EVENT: 'workflow_dispatch', REF: MAIN, SWITCH: 'off' });
});

test('the dev repository deploys nothing else', () => {
  buildsOnly({ REPOSITORY: DEV, EVENT: 'workflow_dispatch', REF: 'refs/heads/side' });
  buildsOnly({ REPOSITORY: DEV, EVENT: 'release', REF: TAG, SWITCH: 'on' });
  buildsOnly({ REPOSITORY: DEV, EVENT: 'pull_request', REF: MAIN });
});

test('without the switch the public repository only builds, whatever starts it', () => {
  for (const SWITCH of ['', 'off', 'true', 'ON', 'on '])
    for (const EVENT of ['push', 'release', 'workflow_dispatch', 'pull_request'])
      for (const REF of [MAIN, TAG, 'refs/pull/1/merge']) buildsOnly({ REPOSITORY: PUBLIC, EVENT, REF, SWITCH });
});

test('with the switch the public repository deploys a release or a run by hand on a tag v*', () => {
  deploys({ REPOSITORY: PUBLIC, EVENT: 'release', REF: TAG, SWITCH: 'on' });
  deploys({ REPOSITORY: PUBLIC, EVENT: 'workflow_dispatch', REF: TAG, SWITCH: 'on' });
});

test('with the switch the public repository still only builds a push, a branch, another tag and a pre-release', () => {
  buildsOnly({ REPOSITORY: PUBLIC, EVENT: 'push', REF: MAIN, SWITCH: 'on' });
  buildsOnly({ REPOSITORY: PUBLIC, EVENT: 'push', REF: TAG, SWITCH: 'on' });
  buildsOnly({ REPOSITORY: PUBLIC, EVENT: 'workflow_dispatch', REF: MAIN, SWITCH: 'on' });
  buildsOnly({ REPOSITORY: PUBLIC, EVENT: 'workflow_dispatch', REF: 'refs/tags/test', SWITCH: 'on' });
  buildsOnly({ REPOSITORY: PUBLIC, EVENT: 'release', REF: TAG, SWITCH: 'on', PRERELEASE: 'true' });
});

test('a tag whose commit is not on main stops the run, with no environment', () => {
  const run = target({ REPOSITORY: PUBLIC, EVENT: 'release', REF: TAG, SWITCH: 'on', GITHUB_SHA: offMain });
  assert.equal(run.status, 1);
  assert.equal(run.output, '');
  assert.match(run.text, /v1\.2\.3 is not on main/);
});

test('a fork never deploys, with its own switch too', () => {
  for (const REPOSITORY of ['someone/madison', 'someone/madison-dev'])
    for (const EVENT of ['push', 'release', 'workflow_dispatch'])
      for (const REF of [MAIN, TAG]) buildsOnly({ REPOSITORY, EVENT, REF, SWITCH: 'on' });
});

test('cloud-deploy.yml takes the environment from this script only', () => {
  assert.match(workflow, /SWITCH: \$\{\{ vars\.CLOUD_DEPLOY \}\}/);
  assert.match(workflow, /run: \.github\/ci\/deploy-target\.sh/);
  assert.match(workflow, /if: needs\.build\.outputs\.environment != ''/);
  const environments = [...workflow.matchAll(/^ {4}environment: (.+)$/gm)].map((match) => match[1]);
  assert.deepEqual(environments, ['${{ needs.build.outputs.environment }}', '${{ needs.build.outputs.environment }}']);
});
