/**
 * Tests of scripts/new-owner: what it asks, and what it sends to the database. No Docker: a `docker` that writes down how it was
 * called. What the SQL does is tested on the real tables in apps/web/libs/auth/__tests__/local-zernio-login.test.ts.
 *
 *   node --test scripts/new-owner.test.mjs
 */
import './checks/test-temp.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';

const REPO = join(import.meta.dirname, '..');
const SQL = readFileSync(join(REPO, 'scripts/new-owner.sql'), 'utf8');

/** A Madison folder with only what the script reads. `running`: what `docker compose ps` says. `takes`: whether the database takes it. `webKey`: the Zernio key of the web app that runs. `stops`: whether the agent stops. `cuts`: so many signals come, each while the agent stops. `cutsDatabase`: one comes while the database works. `owned`: the owner's rows after it. */
function install({
  running = 'id-1',
  takes = true,
  env = null,
  webKey = '',
  stops = true,
  cuts = 0,
  cutsDatabase = false,
  owned = '1',
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'madison-new-owner-'));
  for (const folder of ['scripts', 'bin']) mkdirSync(join(root, folder));
  for (const file of ['new-owner', 'new-owner.sql']) cpSync(join(REPO, 'scripts', file), join(root, 'scripts', file));
  if (env !== null) writeFileSync(join(root, '.env'), env);
  const docker = `#!/bin/sh
echo "$*" >> '${root}/calls'
case "$*" in
  *' ps '*web) echo 'id-2' ;;
  *' ps '*) echo '${running}' ;;
  *' web sh -c '*) for check in "$@"; do :; done; ZERNIO_STAFF_API_KEY='${webKey}' sh -c "$check" ;;
  *' stop '*) n=$(grep -c ' stop ' '${root}/calls'); [ "$n" -gt ${cuts} ] || { kill -TERM $PPID; sleep 1; }; exit ${stops ? 0 : 1} ;;
  *' start '*) ;;
  *pg_terminate_backend*) ;;
  *'count(*)'*) echo '${owned}' ;;
  *) echo "$*" > '${root}/called'; cat > '${root}/sent'; ${cutsDatabase ? 'kill -TERM $PPID; sleep 1; ' : ''}exit ${takes ? 0 : 1} ;;
esac
`;
  writeFileSync(join(root, 'bin/docker'), docker, { mode: 0o755 });
  const commandEnv = { PATH: `${join(root, 'bin')}${delimiter}${process.env.PATH}`, HOME: root };
  const runWith = (more, ...args) =>
    spawnSync('bash', [join(root, 'scripts/new-owner'), ...args], {
      cwd: tmpdir(),
      encoding: 'utf8',
      input: '',
      env: { ...commandEnv, ...more },
    });
  const run = (...args) => runWith({}, ...args);
  const read = (name) => (existsSync(join(root, name)) ? readFileSync(join(root, name), 'utf8') : null);
  const calls = () => (read('calls') ?? '').trim().split('\n');
  return { root, env: commandEnv, run, runWith, sent: () => read('sent'), called: () => read('called'), calls };
}

test('with --yes it sends the one transaction to the database, and stops at the first error in it', () => {
  const madison = install();
  const { status, stdout } = madison.run('--yes');
  assert.equal(status, 0);
  assert.equal(madison.sent(), SQL);
  assert.match(madison.called(), /ON_ERROR_STOP=1/);
  assert.match(stdout, /keeps the chats/);
  assert.match(stdout, /Log in with Zernio/);
});

test('without a terminal and without --yes it changes nothing', () => {
  const madison = install();
  const { status, stderr } = madison.run();
  assert.equal(status, 1);
  assert.match(stderr, /add --yes/);
  assert.equal(madison.sent(), null);
});

test('it says that Madison must run, that the database refused, and how it is used', () => {
  const stopped = install({ running: '' });
  const answer = stopped.run('--yes');
  assert.equal(answer.status, 1);
  assert.match(answer.stderr, /docker compose up -d/);
  assert.equal(stopped.sent(), null);
  const refused = install({ takes: false }).run('--yes');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /nothing changed/);
  assert.doesNotMatch(refused.stdout, /Done/);
  assert.equal(install().run('--all').status, 2);
  const noDatabase = install().run('--yes', '--no-docker');
  assert.equal(noDatabase.status, 1);
  assert.match(noDatabase.stderr, /DATABASE_URL/);
});

test('--no-docker sends the same transaction through the driver of the clone, with no password on a command line', () => {
  const madison = install();
  const driver = join(madison.root, 'packages/core/node_modules/pg');
  mkdirSync(driver, { recursive: true });
  writeFileSync(join(madison.root, 'packages/core/package.json'), '{}');
  writeFileSync(
    join(driver, 'index.js'),
    `exports.Client = class {
      constructor({ connectionString }) { this.url = connectionString }
      async connect() {}
      async query(sql) {
        if (this.url.endsWith('/refuses')) throw new Error('no')
        require('node:fs').writeFileSync(${JSON.stringify(join(madison.root, 'sent'))}, sql)
      }
      async end() {}
    }`,
  );
  const url = 'postgres://madison:made-up@127.0.0.1:1';
  const refused = madison.runWith({ DATABASE_URL: `${url}/refuses` }, '--yes', '--no-docker');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /nothing changed/);
  const { status, stdout, stderr } = madison.runWith({ DATABASE_URL: `${url}/madison` }, '--yes', '--no-docker');
  assert.equal(status, 0, stderr);
  assert.equal(madison.sent(), SQL);
  assert.equal(madison.called(), null);
  assert.match(stdout, /stop the agent service/);
  const withKey = madison.runWith({ DATABASE_URL: `${url}/refuses`, ZERNIO_API_KEY: 'made-up' }, '--yes', '--no-docker');
  assert.equal(withKey.status, 1);
  assert.match(withKey.stderr, /the settings have a Zernio key/);
  assert.doesNotMatch(stdout + stderr, /made-up/);
});

// A terminal of its own for the script. Its `script` command is another one on a Mac.
test('in a terminal it asks, and only a yes goes on', { skip: process.platform !== 'linux' }, () => {
  for (const [answer, sent] of [
    ['n', null],
    ['', null],
    ['y', SQL],
  ]) {
    const madison = install();
    const { stdout } = spawnSync('script', ['-qec', `bash '${madison.root}/scripts/new-owner'`, '/dev/null'], {
      encoding: 'utf8',
      input: `${answer}\n`,
      env: madison.env,
      timeout: 20_000,
    });
    assert.match(stdout, /Go on\?/);
    assert.equal(madison.sent(), sent, `answer "${answer}"`);
  }
});

test('a Zernio key in .env, or in the web app that runs, stops it before anything changes, and is never shown', () => {
  const made = 'made-up-key-of-a-test';
  for (const [with_, said] of [
    [{ env: `A=1\nZERNIO_API_KEY=${made}\n` }, /your \.env has a Zernio key/],
    [{ env: `export ZERNIO_RULES_API_KEY = "${made}"\n` }, /your \.env has a Zernio key/],
    [{ env: `ZERNIO_API_KEY='${made}'\n` }, /your \.env has a Zernio key/],
    [{ webKey: made }, /the web app that runs still has a Zernio key/],
  ]) {
    const madison = install(with_);
    const { status, stdout, stderr } = madison.run('--yes');
    assert.equal(status, 1);
    assert.match(stderr, said);
    assert.doesNotMatch(stdout + stderr, new RegExp(made));
    assert.equal(madison.sent(), null);
    assert.ok(!madison.calls().some((call) => / stop /.test(call)), 'the agent goes on');
  }
  const empty = install({
    env: 'ZERNIO_API_KEY=\n# ZERNIO_API_KEY=x\nZERNIO_RULES_API_KEY= # none\nZERNIO_API_KEY=""\nZERNIO_STAFF_API_KEY = \'\'\n',
  });
  assert.equal(empty.run('--yes').status, 0);
  assert.equal(empty.sent(), SQL);
});

test('the agent is off while the owner changes, and starts again, also when the database refuses', () => {
  for (const takes of [true, false]) {
    const madison = install({ takes });
    assert.equal(madison.run('--yes').status, takes ? 0 : 1);
    const order = madison.calls().map((call) => / (stop|start|psql) /.exec(call)?.[1]);
    // Two more questions after a refusal: what the database did.
    assert.deepEqual(order.filter(Boolean), ['stop', 'psql', ...(takes ? [] : ['psql', 'psql']), 'stop', 'start']);
  }
  // A signal while the agent stops: the start waits for that stop, or the agent would stay off.
  const cut = install({ cuts: 1 });
  assert.notEqual(cut.run('--yes').status, 0);
  assert.equal(cut.sent(), null);
  const calls = cut.calls().map((call) => / (stop|start) /.exec(call)?.[1]);
  assert.deepEqual(calls.filter(Boolean), ['stop', 'stop', 'start']);
  // And a second one, while that stop waits: once more.
  const again = install({ cuts: 2 });
  assert.notEqual(again.run('--yes').status, 0);
  const more = again.calls().map((call) => / (stop|start) /.exec(call)?.[1]);
  assert.deepEqual(more.filter(Boolean), ['stop', 'stop', 'start', 'stop', 'start']);
  const stays = install({ stops: false });
  const { status, stderr } = stays.run('--yes');
  assert.equal(status, 1);
  assert.match(stderr, /the agent did not stop, so nothing changed/);
  assert.equal(stays.sent(), null);
});

test('stopped while the database works, it says what the database did', () => {
  for (const [owned, said] of [
    ['0', /Madison has no owner now/],
    ['1', /nothing changed/],
    ['', /does not say whether Madison forgot its owner/],
  ]) {
    const madison = install({ cutsDatabase: true, owned });
    const { status, stdout, stderr } = madison.run('--yes');
    assert.notEqual(status, 0);
    assert.match(stderr, said);
    assert.doesNotMatch(stdout, /Done/);
    assert.match(madison.calls().at(-1), / start agent$/);
  }
});
