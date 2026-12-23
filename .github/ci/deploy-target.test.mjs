import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const script = fileURLToPath(new URL('./deploy-target.sh', import.meta.url));
const read = (name) => readFileSync(new URL(`../workflows/${name}.yml`, import.meta.url), 'utf8');
const workflow = read('cloud-deploy');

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
  // The private repository has its variable, unless a test says something else.
  const run = target({ ...(settings.REPOSITORY === DEV && { DEV_REPOSITORY: 'true' }), ...settings });
  assert.deepEqual([run.status, run.output], [0, line], JSON.stringify(settings));
}
const deploys = (settings) => expectOutput(settings, 'environment=production\n');
const buildsOnly = (settings) => expectOutput(settings, 'environment=\n');

const DEV = 'zernio-dev/private';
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

test('a fork never deploys, with its own switch and variable too', () => {
  // The last ones: the short name of the private repository, and owners that only look like ours.
  for (const REPOSITORY of ['someone/madison', 'someone/private', 'zernio-dev-2/private', 'someone/zernio-dev'])
    for (const EVENT of ['push', 'release', 'workflow_dispatch'])
      for (const REF of [MAIN, TAG])
        for (const DEV_REPOSITORY of ['', 'true']) buildsOnly({ REPOSITORY, EVENT, REF, SWITCH: 'on', DEV_REPOSITORY });
});

test('a repository of zernio-dev without the variable, or with another value, never deploys', () => {
  for (const DEV_REPOSITORY of [undefined, '', 'false', 'True', 'true ', 'on', '1'])
    for (const SWITCH of ['', 'on'])
      for (const REF of [MAIN, TAG])
        for (const EVENT of ['push', 'workflow_dispatch']) buildsOnly({ REPOSITORY: DEV, EVENT, REF, SWITCH, DEV_REPOSITORY });
});

test('the variable of the private repository gives the public one nothing', () => {
  const settings = { REPOSITORY: PUBLIC, DEV_REPOSITORY: 'true' };
  for (const SWITCH of ['', 'on']) for (const EVENT of ['push', 'workflow_dispatch']) buildsOnly({ ...settings, EVENT, REF: MAIN, SWITCH });
  buildsOnly({ ...settings, EVENT: 'workflow_dispatch', REF: TAG });
  deploys({ ...settings, EVENT: 'workflow_dispatch', REF: TAG, SWITCH: 'on' });
});

// The guards that are written in the workflow files. GitHub's `==`, `!=` and `&&` mean the same in JavaScript for these texts.
const IS_DEV =
  "github.repository_owner == 'zernio-dev' && github.repository != 'zernio-dev/madison' && vars.CLOUD_DEV_REPOSITORY == 'true'";

test('the guard in the workflow files is true for the private repository only', () => {
  const guard = (repository, CLOUD_DEV_REPOSITORY = '') =>
    runInNewContext(IS_DEV, { github: { repository, repository_owner: repository.split('/')[0] }, vars: { CLOUD_DEV_REPOSITORY } });
  assert.equal(guard(DEV, 'true'), true);
  for (const value of ['', 'false', 'on']) assert.equal(guard(DEV, value), false);
  for (const repository of [PUBLIC, 'someone/madison', 'someone/private'])
    for (const value of ['', 'true']) assert.equal(guard(repository, value), false, repository);
});

test('cloud-deploy.yml: every step that says or keeps more in the private repository has the whole guard', () => {
  const values = (name) => [...workflow.matchAll(new RegExp(`^ +${name}: (.+)$`, 'gm'))].map((match) => match[1]);
  assert.deepEqual(
    values('PRINT_ERRORS'),
    Array.from({ length: 5 }, () => `\${{ ${IS_DEV} }}`),
  );
  assert.deepEqual(values('PRINT_COUNTS'), [`\${{ ${IS_DEV} }}`]);
  assert.deepEqual(values('IS_DEV'), [`\${{ ${IS_DEV} }}`]);
  assert.deepEqual(values('DEV_REPOSITORY'), ['${{ vars.CLOUD_DEV_REPOSITORY }}']);
  assert.ok(workflow.includes(`- name: Keep the smoke test's screenshots\n        if: failure() && ${IS_DEV}\n`));
  // No guard of another form.
  assert.equal(workflow.match(/github\.repository [!=]=/g).length, 8);
  assert.equal(workflow.split(IS_DEV).length - 1, 8);
});

test('the workflows that are started by hand run in the private repository only, on main', () => {
  for (const name of ['cloud-db-setup', 'cloud-stop', 'cloud-token-check']) {
    const jobs = read(name).split('\njobs:\n')[1];
    assert.equal(jobs.match(/^ {2}[\w-]+:$/gm).length, 1, name);
    const guards = [...jobs.matchAll(/^ {4}if: (.+)$/gm)].map((match) => match[1]);
    assert.deepEqual(guards, [`${IS_DEV} && github.ref == 'refs/heads/main'`], name);
  }
});

test('cloud-deploy.yml takes the environment from this script only', () => {
  assert.match(workflow, /SWITCH: \$\{\{ vars\.CLOUD_DEPLOY \}\}/);
  assert.match(workflow, /run: \.github\/ci\/deploy-target\.sh/);
  assert.match(workflow, /if: needs\.build\.outputs\.environment != ''/);
  const environments = [...workflow.matchAll(/^ {4}environment: (.+)$/gm)].map((match) => match[1]);
  assert.deepEqual(environments, ['${{ needs.build.outputs.environment }}']);
});
