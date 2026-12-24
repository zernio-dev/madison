// Which version of the hosted app is live, and which run may replace it. Run: node --test .github/ci/live-version.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { isOfAnother, mayDeploy, readLiveVersion } from './live-version.mjs';

const WORKFLOW = readFileSync(new URL('../workflows/cloud-deploy.yml', import.meta.url), 'utf8');
const DEV = 'zernio-dev/private';
const PUBLIC = 'zernio-dev/madison';
const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const OTHER = 'c'.repeat(40);

const marked = (text) => ({
  bindings: [
    { type: 'secret_text', name: 'MADISON_SECRET_KEY' },
    { type: 'plain_text', name: 'MADISON_DEPLOYED_FROM', text },
  ],
});
const httpError = (status, ...codes) => Object.assign(new Error(`HTTP ${status}`), { status, codes });
/** Cloudflare's answers in order; an Error is thrown. */
function cloudflare(...answers) {
  const asked = [];
  const api = async (method, path) => {
    asked.push(`${method} ${path}`);
    const answer = answers[Math.min(asked.length, answers.length) - 1];
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { api, asked };
}
const noWait = async () => {};

const decide = (settings) => mayDeploy({ repository: DEV, commit: NEW, replaces: '', contains: (commit) => commit === OLD, ...settings });
const goes = (settings) => assert.equal(decide(settings).ok, true, JSON.stringify(settings));
const stops = (settings, why) => {
  const said = decide(settings);
  assert.equal(said.ok, false, JSON.stringify(settings));
  assert.match(said.why, why);
};

test('reads the repository and the commit from the app Worker, with a read only', async () => {
  const { api, asked } = cloudflare(marked(`${DEV}@${OLD}`));
  assert.deepEqual(await readLiveVersion(api, noWait), { repository: DEV, commit: OLD });
  assert.deepEqual(asked, ['GET /workers/scripts/madison/settings']);
});

test('no Worker and a Worker without the marker are two answers', async () => {
  assert.equal(await readLiveVersion(cloudflare(httpError(404, 10007)).api, noWait), undefined);
  assert.equal(await readLiveVersion(cloudflare({ bindings: [] }).api, noWait), null);
});

test('an answer that cannot be read is tried again, and is never taken for "no version"', async () => {
  const slow = cloudflare(httpError(500), marked(`${PUBLIC}@${OLD}`));
  assert.deepEqual(await readLiveVersion(slow.api, noWait), { repository: PUBLIC, commit: OLD });
  // A wrong account is a 404 too, and so is the page of a proxy.
  for (const bad of [
    httpError(403),
    httpError(404, 7003),
    httpError(404),
    {},
    marked('madison'),
    marked(`${DEV}@abc`),
    marked(`${DEV}@${OLD}\n`),
    marked(undefined),
  ]) {
    const { api, asked } = cloudflare(bad);
    await assert.rejects(readLiveVersion(api, noWait));
    assert.equal(asked.length, 3);
  }
});

test('a repository goes on from its own version: the same commit, or an older one of its history', () => {
  for (const repository of [DEV, PUBLIC]) for (const commit of [OLD, NEW]) goes({ repository, live: { repository, commit } });
});

test('an older version does not go over a newer one by itself', () => {
  stops({ live: { repository: DEV, commit: OTHER } }, /not in the history/);
});

test('the version of another repository stays, also with a commit that this one has', () => {
  stops({ repository: PUBLIC, live: { repository: DEV, commit: OLD } }, /^live now is [0-9a-f]{40} of another repository\. To change that/);
  stops({ repository: DEV, live: { repository: PUBLIC, commit: OLD } }, /^live now is [0-9a-f]{40} of another repository\. To change that/);
  stops({ repository: 'someone/madison', live: { repository: PUBLIC, commit: OLD } }, /another repository/);
});

test('by hand: the exact live commit lets the other repository take over, and lets an older version go back', () => {
  goes({ repository: PUBLIC, live: { repository: DEV, commit: OTHER }, replaces: OTHER });
  goes({ repository: DEV, live: { repository: PUBLIC, commit: OTHER }, replaces: OTHER });
  goes({ live: { repository: DEV, commit: OTHER }, replaces: OTHER });
});

test('by hand: another commit, or a short one, stops the run, also when it could go on without', () => {
  for (const replaces of [OLD, OTHER.slice(0, 12), 'yes'])
    stops({ repository: PUBLIC, live: { repository: DEV, commit: OTHER }, replaces }, /names another commit/);
  stops({ live: { repository: DEV, commit: OLD }, replaces: OTHER }, /names another commit/);
});

test('a re-run of a take-over or a way back that was red after the app Worker goes on, with its old `replaces`', () => {
  for (const repository of [DEV, PUBLIC]) goes({ repository, live: { repository, commit: NEW }, replaces: OTHER });
  // The same commit id in the other repository is not this run's own version.
  stops({ repository: PUBLIC, live: { repository: DEV, commit: NEW }, replaces: OTHER }, /names another commit/);
});

test("whose app it is: without the marker it is another's for each repository, and no app is nobody's", () => {
  const of = (repository) => ({ repository, commit: OLD });
  assert.deepEqual(
    [of(DEV), of(PUBLIC), null, undefined].map((live) => isOfAnother(live, DEV)),
    [false, true, true, false],
  );
  assert.deepEqual(
    [of(DEV), of(PUBLIC), null, undefined].map((live) => isOfAnother(live, PUBLIC)),
    [true, false, true, false],
  );
});

test('cloud-db-setup.yml brings no new migration to the app of another repository, and sets the passwords only with its login roles', () => {
  const setup = readFileSync(new URL('../workflows/cloud-db-setup.yml', import.meta.url), 'utf8');
  const steps = setup.slice(setup.indexOf('\n    steps:\n')).split(/\n(?= {6}- )/);
  const at = (text) => steps.findIndex((step) => step.includes(text));
  const look = at('run: node .github/ci/live-version.mjs --owner');
  const migrate = at('node packages/core/db/migrate.ts');
  assert.match(steps[look], /\n {8}id: live\n/);
  assert.ok(look > 0 && look < at('cloud-setup.ts mark "') && look < migrate);
  // Other login roles than the ones of the live version stop the run before anything changes.
  const roles = at('live-roles.ts');
  assert.equal(roles, look + 1);
  assert.ok(steps[roles].includes("if: steps.live.outputs.other != 'false'\n"));
  // Only `other=false` lets a new migration in: an empty output does not.
  assert.ok(steps[migrate].includes("NO_NEW: ${{ steps.live.outputs.other != 'false' && '--no-new' || '' }}\n"));
  assert.match(steps[migrate], /node packages\/core\/db\/migrate\.ts \$NO_NEW$/m);
  // The steps after it, with the passwords, ask nothing of the other repository.
  const passwords = at('hyperdrive.mjs upsert');
  assert.ok(passwords > migrate);
  for (const step of steps.slice(migrate + 1)) assert.doesNotMatch(step, /steps\.live/);
});

// The whole script, against a made-up Cloudflare in the same process: --import puts the answer in place of `fetch`.
function run(answer, repository, ...args) {
  const fake = `data:text/javascript,globalThis.fetch=async()=>new Response(${encodeURIComponent(JSON.stringify(JSON.stringify(answer.body)))},{status:${answer.status}})`;
  const folder = mkdtempSync(join(tmpdir(), 'live-version-'));
  const output = join(folder, 'output');
  try {
    const { status, stdout } = spawnSync(
      process.execPath,
      ['--import', fake, new URL('./live-version.mjs', import.meta.url).pathname, ...args],
      {
        env: {
          PATH: process.env.PATH,
          CLOUDFLARE_API_TOKEN: 't',
          CLOUDFLARE_ACCOUNT_ID: 'a',
          GITHUB_REPOSITORY: repository,
          GITHUB_SHA: NEW,
          GITHUB_OUTPUT: output,
        },
        encoding: 'utf8',
      },
    );
    return { status, stdout, output: existsSync(output) ? readFileSync(output, 'utf8') : '' };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
const live = (repository) => ({ status: 200, body: { success: true, result: marked(`${repository}@${OTHER}`) } });
const noWorker = {
  status: 404,
  body: { success: false, errors: [{ code: 10007, message: 'This Worker does not exist on your account.' }] },
};

test('the script with --owner says in its output whether another repository deploys the app', () => {
  const own = run(live(DEV), DEV, '--owner');
  assert.deepEqual([own.status, own.output], [0, `other=false\nrepository=${DEV}\ncommit=${'c'.repeat(40)}\n`]);
  assert.equal(run(noWorker, DEV, '--owner').output, 'other=false\n');
  const other = run(live(PUBLIC), DEV, '--owner');
  assert.deepEqual(
    [other.status, other.output, other.stdout],
    [0, `other=true\nrepository=${PUBLIC}\ncommit=${'c'.repeat(40)}\n`, 'Another repository deploys the app\n'],
  );
  // No answer that it can read: red, and no output.
  const unread = run({ status: 404, body: { success: false, errors: [{ code: 7003, message: 'x' }] } }, DEV, '--owner');
  assert.deepEqual([unread.status, unread.output], [1, '']);
});

test('the script without it: a version that is not in the history stops, and the exit code says so', () => {
  const stopped = run(live(DEV), DEV);
  assert.equal(stopped.status, 1);
  assert.match(stopped.stdout, /^::error::Nothing was changed: live now is /);
  // The log can be public: it names no other repository.
  assert.ok(!run(live(DEV), PUBLIC).stdout.includes(DEV));
  assert.equal(run(noWorker, DEV).status, 0);
});

test('without the marker nobody goes on, with `replaces` too', () => {
  for (const repository of [DEV, PUBLIC, 'someone/madison'])
    for (const replaces of ['', OLD]) stops({ live: null, repository, replaces }, /does not say where it came from/);
  const unmarked = { status: 200, body: { success: true, result: { bindings: [] } } };
  const stopped = run(unmarked, DEV);
  assert.equal(stopped.status, 1);
  assert.match(stopped.stdout, /^::error::Nothing was changed: the live version does not say where it came from/);
  // cloud-db-setup.yml then brings no new migration.
  assert.equal(run(unmarked, DEV, '--owner').output, 'other=true\n');
});

test('the first deploy ever goes on, and has nothing to replace', () => {
  goes({ live: undefined });
  stops({ live: undefined, replaces: OLD }, /none to replace/);
});

test('the script fails closed without its settings, and says that nothing was changed', () => {
  const run = spawnSync(process.execPath, [new URL('./live-version.mjs', import.meta.url).pathname], {
    env: { PATH: process.env.PATH },
    encoding: 'utf8',
  });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /^::error::Nothing was changed: /);
});

test('cloud-deploy.yml: the check comes before every step that changes something, and has the whole history', () => {
  const deploy = WORKFLOW.slice(WORKFLOW.indexOf('\n  deploy:\n'));
  const check = deploy.indexOf('node .github/ci/live-version.mjs 2>&1 | sed');
  assert.ok(check > 0);
  for (const step of ['hyperdrive.mjs fill', 'hyperdrive.mjs limit', 'cloud-setup.ts check', 'migrate.ts', 'wrangler deploy'])
    assert.ok(deploy.indexOf(step) > check, step);
  assert.ok(deploy.indexOf('fetch-depth: 0\n') > 0 && deploy.indexOf('fetch-depth: 0\n') < check);
  assert.match(
    deploy,
    /REPLACES: \$\{\{ inputs\.replaces \}\}\n\s+run: \|\n\s+set -euo pipefail\n\s+node \.github\/ci\/live-version\.mjs /,
  );
});

test('cloud-deploy.yml: the app Worker gets the marker', () => {
  assert.match(WORKFLOW, /VAR_MADISON_DEPLOYED_FROM: \$\{\{ github\.repository \}\}@\$\{\{ github\.sha \}\}\n/);
  assert.match(WORKFLOW, /for name in [A-Z_ ]+ MADISON_DEPLOYED_FROM; do\n\s+value_name="VAR_\$name"/);
});

// The step's own script, with made-up settings.
const settingsStep = WORKFLOW.split(/\n(?= {6}- )/).find((step) => step.includes("name: Check the environment's secrets and variables"));
const NAMES = [...settingsStep.matchAll(/^ +HAS_([A-Z0-9_]+): /gm)].map((match) => match[1]);
function checkSettings(settings) {
  const script = settingsStep.slice(settingsStep.indexOf('run: |\n') + 'run: |\n'.length).replaceAll(/^ {10}/gm, '');
  return spawnSync('bash', ['-c', script], { env: { PATH: process.env.PATH, ...settings }, encoding: 'utf8' });
}
const all = Object.fromEntries(NAMES.map((name) => [`HAS_${name}`, 'true']));

test('cloud-deploy.yml: with all secrets and variables the deploy goes on', () => {
  assert.equal(NAMES.length, 13);
  const run = checkSettings(all);
  assert.deepEqual([run.status, run.stdout, run.stderr], [0, '', '']);
});

test('cloud-deploy.yml: each one that is missing stops the deploy as its first step, with its name', () => {
  assert.ok(WORKFLOW.indexOf(settingsStep) < WORKFLOW.indexOf('uses: actions/checkout', WORKFLOW.indexOf('\n  deploy:\n')));
  for (const name of NAMES) {
    const run = checkSettings({ ...all, [`HAS_${name}`]: 'false' });
    assert.equal(run.status, 1, name);
    assert.equal(run.stdout, `::error::Nothing was changed: this environment has no ${name}\n`);
  }
  const two = checkSettings({ ...all, HAS_CLOUD_URL: 'false', HAS_R2_ACCESS_KEY_ID: 'false' });
  assert.match(two.stdout, /has no R2_ACCESS_KEY_ID CLOUD_URL\n$/);
});

test('cloud-deploy.yml: the first step asks for every secret that a Worker must have', () => {
  const required = /"required": \[([^\]]+)\]/.exec(readFileSync(new URL('../../infra/worker/wrangler.jsonc', import.meta.url), 'utf8'))[1];
  for (const [, name] of required.matchAll(/"([A-Z0-9_]+)"/g)) assert.ok(NAMES.includes(name), name);
});
