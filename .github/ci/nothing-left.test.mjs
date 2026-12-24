import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const SCRIPT = new URL('./nothing-left.sh', import.meta.url).pathname;
const WORKFLOW = readFileSync(new URL('../workflows/cloud-deploy.yml', import.meta.url), 'utf8');
const STEPS = WORKFLOW.slice(WORKFLOW.indexOf('\n  deploy:\n'), WORKFLOW.indexOf('\n  clean:\n')).split(/\n(?= {6}- )/);
const at = (text) => {
  const found = STEPS.findIndex((step) => step.includes(text));
  assert.ok(found > 0, text);
  return found;
};

/** The script in a made-up runner: `files` are its files, `git` settings of the checkout, `env` more variables. */
function look({ files = {}, git = [], env = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'nothing-left-'));
  try {
    for (const folder of ['home', 'temp', 'checkout']) mkdirSync(join(root, folder));
    const base = { PATH: process.env.PATH, HOME: join(root, 'home'), RUNNER_TEMP: join(root, 'temp'), GIT_CONFIG_NOSYSTEM: '1' };
    const cwd = join(root, 'checkout');
    spawnSync('git', ['init', '-q'], { cwd, env: base });
    for (const [key, value] of git) spawnSync('git', ['config', key, value], { cwd, env: base });
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    const { status, stdout, stderr } = spawnSync(SCRIPT, { cwd, env: { ...base, ...env }, encoding: 'utf8' });
    return { status, stdout, stderr, logs: existsSync(join(root, 'temp/migrate.log')) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('a clean runner goes on, and the logs of the database steps are gone', () => {
  const run = look({ files: { 'temp/migrate.log': 'x', 'home/.docker/config.json': '{"auths":{"docker.io":{}}}' } });
  assert.deepEqual([run.status, run.stderr, run.logs], [0, '', false]);
});

test('each login, key or note that is left stops the smoke test, and its value is not printed', () => {
  const value = 'made-up-value';
  const cases = [
    [{ files: { 'temp/workspace-secrets.a1b2c3': value } }, 'a file with Worker secrets'],
    [{ files: { 'temp/worker-secrets.a1b2c3': value } }, 'a file with Worker secrets'],
    [{ files: { 'temp/scheduler-secrets.a1b2c3': value } }, 'a file with Worker secrets'],
    [{ files: { 'temp/docker-login.a1b2c3/config.json': value } }, 'the folder of the login to the image store'],
    [
      { files: { 'home/.docker/config.json': `{"auths":{"registry.cloudflare.com":{"auth":"${value}"}}}` } },
      'a login to the image store in the home folder',
    ],
    [{ files: { 'home/.config/.wrangler/config/default.toml': value } }, 'a login of wrangler'],
    [{ files: { 'home/.wrangler/logs/a.log': value } }, 'a log of wrangler'],
    [{ files: { 'checkout/apps/web/node_modules/.cache/wrangler/wrangler-account.json': value } }, "wrangler's note of the account"],
    [{ files: { 'checkout/infra/worker/.wrangler/cache/wrangler-account.json': value } }, "wrangler's note of the account"],
    [{ git: [['http.https://github.com/.extraheader', value]] }, 'the token of the checkout'],
    [{ files: { 'temp/git-credentials-1.config': value } }, 'the token of the checkout'],
    [{ env: { CLOUDFLARE_API_TOKEN: value } }, 'the variable CLOUDFLARE_API_TOKEN'],
    [{ env: { DATABASE_URL: '' } }, 'the variable DATABASE_URL'],
  ];
  for (const [state, kind] of cases) {
    const run = look(state);
    assert.deepEqual([run.status, run.stdout], [1, `::error::Still on the runner after the deploy: ${kind}\n`], kind);
    assert.ok(!run.stderr.includes(value));
  }
});

test('cloud-deploy.yml: the check is after every deploy step, and no smoke test starts without it', () => {
  const clean = at('run: .github/ci/nothing-left.sh');
  STEPS.forEach((step, index) => {
    if (/wrangler deploy|hyperdrive\.mjs|migrate\.ts|workers-dev-off\.mjs/.test(step.replaceAll(/^\s*#.*$/gm, '')))
      assert.ok(index < clean, step.slice(0, 80));
  });
  for (const [step, before] of [
    ["Install the smoke test's browser", 'clean'],
    ["Open the smoke test's session", 'no-root'],
    ['Open the sessions for the chat turns', 'smoke-session'],
    ['- name: Smoke test', 'smoke-session'],
  ])
    assert.ok(STEPS[at(step)].includes(`if: \${{ !cancelled() && steps.${before}.outcome == 'success' }}\n`), step);
});

test('cloud-deploy.yml: no step of the smoke test gets a value of Cloudflare, and the browser gets no secret at all', () => {
  const secrets = (step) => [...step.matchAll(/secrets(?:\.([A-Z0-9_]+)|\[)/g)].map((match) => match[1] ?? 'any');
  const allowed = new Set(['MADISON_MIGRATIONS_URL', 'BETTER_AUTH_SECRET', 'MADISON_SECRET_KEY']);
  for (const step of STEPS.slice(at('run: .github/ci/nothing-left.sh'))) {
    for (const name of secrets(step)) assert.ok(allowed.has(name), name);
    if (/playwright/.test(step)) assert.deepEqual(secrets(step), []);
  }
  // Nor from the job or the whole file: only a step has secrets.
  assert.deepEqual(secrets(WORKFLOW.slice(0, WORKFLOW.indexOf('\n  deploy:\n'))), []);
  assert.deepEqual(secrets(STEPS[0]), []);
  assert.doesNotMatch(WORKFLOW, /GITHUB_ENV/);
});

test('cloud-deploy.yml: the login to the image store is in a folder of its own step, which takes it away', () => {
  const step = STEPS[at('- name: Deploy the workspace Worker')];
  const login = step.indexOf('export DOCKER_CONFIG\n');
  assert.ok(login > 0 && login < step.indexOf('exec wrangler deploy'));
  assert.match(step, /trap 'rm -f -- "\$secrets_file"; rm -rf -- "\$DOCKER_CONFIG"' EXIT\n/);
  assert.match(WORKFLOW, /^ {2}WRANGLER_WRITE_LOGS: "false"$/m);
});

test('cloud-deploy.yml: the last step of a red run says that the new version is live, and the way back', () => {
  const last = STEPS.at(-1);
  assert.ok(last.includes("if: ${{ (failure() || cancelled()) && steps.app.outcome == 'success' }}\n"));
  assert.match(STEPS[at('- name: Deploy the app Worker')], /\n {8}id: app\n/);
  const script = last.slice(last.indexOf('run: |\n') + 'run: |\n'.length).replaceAll(/^ {10}/gm, '');
  const env = { PATH: process.env.PATH, GITHUB_SHA: 'a'.repeat(40) };
  const said = spawnSync('bash', ['-c', script], { env, encoding: 'utf8' }).stdout;
  assert.match(said, /^::error::The new version of the app IS live, .*\n$/);
  assert.ok(said.endsWith(` Live now: ${'a'.repeat(40)}\n`));
  // The way back is not one command: an older scheduler alone would run with the queue setting of the new one.
  assert.doesNotMatch(said, /gh workflow run/);
  const title = /read "(.+)" in (\S+\.md)\./.exec(said);
  assert.ok(readFileSync(new URL(`../../${title[2]}`, import.meta.url), 'utf8').includes(`\n## ${title[1]}\n`));
});

test('cloud-deploy.yml: the job that deletes the built app has that right alone, no secret and no code of the repository', () => {
  const clean = WORKFLOW.slice(WORKFLOW.indexOf('\n  clean:\n'));
  assert.ok(clean.includes('\n    needs: [build, deploy]\n    if: ${{ always() && !github.event.repository.private }}\n'));
  assert.ok(clean.includes('\n    permissions:\n      actions: write\n    steps:\n'));
  assert.doesNotMatch(clean, /secrets|environment:|uses:/);
  assert.equal(WORKFLOW.match(/actions: write/g).length, 1);
});
