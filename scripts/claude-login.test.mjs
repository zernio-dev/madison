// scripts/setup --claude-login: the sign-in with a Claude subscription, with a made-up `docker` and a temporary HOME. No real login.

import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const REPO = join(import.meta.dirname, '..');
// In parts, so that the secret scan does not take a made-up key for a real one.
const PREFIX = ['sk', 'ant'].join('-');
const API_KEY = `${PREFIX}-api03-abcdefghijklmnopqrstuvwxyz0123456789`;
const TOKEN = `${PREFIX}-oat01-abcdefghijklmnopqrstuvwxyz0123456789`;
/** What the command leaves in .env: scripts/setup then asks for no other Claude login. */
const NOTE = 'MADISON_CLAUDE_LOGIN=subscription\n';
const BASE = '# mine\nMADISON_POSTGRES_PASSWORD=pw\nMADISON_PORT=3100\n';

const says = (state) => (state === null ? 'exit 1' : `echo '${state}'`);
/** In the step `slow`, `docker` waits, so that a test can stop there. */
const step = (slow, name) => (slow === name ? 'touch "$here/asks"; sleep 30;' : '');
/**
 * `docker` writes its calls down. `login`: the exit code of Anthropic's sign-in; `proof`: what the agent says of that login while
 * another one is in .env; `state`: what it says of the login in use, and `old`: before the agent starts again; `restart`: the exit codes of its starts, the last one repeats.
 */
const docker = ({
  running = true,
  login = 0,
  proof = 'works',
  state = 'ok login null works',
  old = state,
  restart = [0],
  slow = null,
}) => `#!/bin/sh
here="$(dirname "$0")"
echo "$*" >> "$here/docker.log"
case "$*" in
  info*) exit 0 ;;
  "compose ps"*) ${running ? 'echo web; echo agent' : ':'} ;;
  *"claude auth login"*) echo 'Paste code here'; ${step(slow, 'login')} exit ${login} ;;
  *" subscription") ${step(slow, 'proof')} ${proof === null ? 'exit 1' : `echo '${proof}'`} ;;
  *"compose exec -T agent node"*) ${step(slow, 'check')} if [ -e "$here/starts" ]; then ${says(state)}; else ${says(old)}; fi ;;
  *"--no-deps"*)
    grep -v '^#' .env > "$here/env-at-restart"
    echo x >> "$here/starts"
    ${step(slow, 'start')}
    n=$(wc -l < "$here/starts"); i=0
    for code in ${restart.join(' ')}; do i=$((i + 1)); [ "$i" -lt "$n" ] || break; done
    exit "$code" ;;
esac
`;

function install(t, { env = BASE, folder = 'madison', ...fake } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'madison login ')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, folder);
  for (const path of ['scripts/setup', '.env.example', 'compose.yaml', 'examples/company'])
    cpSync(join(REPO, path), join(dir, path), { recursive: true });
  mkdirSync(join(root, 'bin'));
  mkdirSync(join(root, 'home'));
  writeFileSync(join(root, 'bin/docker'), docker(fake));
  chmodSync(join(root, 'bin/docker'), 0o755);
  if (env !== null) writeFileSync(join(dir, '.env'), env, { mode: 0o600 });
  const options = {
    env: {
      PATH: `${join(root, 'bin')}:${process.env.PATH}`,
      HOME: join(root, 'home'),
      MADISON_SETUP_RETRY_WAIT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
    },
    cwd: root,
    encoding: 'utf8',
    timeout: 60_000,
  };
  const run = (input = '', args = ['--claude-login'], more = {}) => {
    const { status, stdout, stderr } = spawnSync(join(dir, 'scripts/setup'), args, {
      ...options,
      env: { ...options.env, ...(input === null ? {} : { MADISON_SETUP_TEST_ANSWERS: '1' }), ...more },
      input: input ?? '',
    });
    const said = stdout + stderr;
    assert.ok(!said.includes(API_KEY) && !said.includes(TOKEN), 'no key and no token is shown');
    assert.deepEqual(leftovers(), [], 'nothing is left behind');
    return { status, said };
  };
  const leftovers = () => readdirSync(dir).filter((name) => name.startsWith('company.setup'));
  const calls = () => (existsSync(join(root, 'bin/docker.log')) ? readFileSync(join(root, 'bin/docker.log'), 'utf8') : '');
  const dotenv = () => readFileSync(join(dir, '.env'), 'utf8');
  return { root, dir, run, calls, dotenv, leftovers, options };
}

test('Anthropic logs in inside the container, as the user of Claude Code and with none of the keys; .env and the agent stay', (t) => {
  const c = install(t);
  const { status, said } = c.run();
  assert.equal(status, 0, said);
  assert.match(said, /Logged in\. Madison uses your Claude subscription\./);
  const login = c
    .calls()
    .split('\n')
    .find((line) => line.includes('auth login'));
  assert.match(
    login,
    /^compose exec -T agent sudo -n -u claude -- \/usr\/bin\/env -i HOME=\/data\/claude .* claude auth login --claudeai$/,
  );
  // One question to the agent, about the login in use.
  assert.equal(c.calls().match(/login\/check\?prove=/g).length, 1);
  assert.match(c.calls(), /process\.exit\(1\)\) 1$/m);
  assert.doesNotMatch(c.calls(), /compose up/, 'nothing starts again');
  // Only a note for a later scripts/setup, one time.
  assert.equal(c.dotenv(), BASE + NOTE);
  assert.equal(c.run().status, 0);
  assert.equal(c.dotenv(), BASE + NOTE);
});

test('the login does not start Madison while a backup or restore runs, or after a restore that stopped half way', (t) => {
  const c = install(t, { running: false });
  mkdirSync(join(c.dir, 'backups'));
  for (const [name, reason] of [
    ['.half-way', /a restore stopped half way, so Madison stays off/],
    ['.running', /a backup or restore runs, so Madison was not started/],
  ]) {
    mkdirSync(join(c.dir, 'backups', name));
    const { status, said } = c.run();
    assert.equal(status, 1);
    assert.match(said, reason);
    rmSync(join(c.dir, 'backups', name), { recursive: true });
  }
  assert.doesNotMatch(c.calls(), /compose up|auth login/);
  assert.equal(c.run().status, 0);
});

for (const [what, line] of [
  ['API key', `ANTHROPIC_API_KEY=${API_KEY}\n`],
  ['token', `export CLAUDE_CODE_OAUTH_TOKEN=${TOKEN}\n`],
  ['API key and the token', `ANTHROPIC_API_KEY=${API_KEY}\nCLAUDE_CODE_OAUTH_TOKEN=${TOKEN}\n`],
]) {
  test(`the ${what} in .env would win: setup asks, and only a yes turns it off, after Claude answered with the login`, (t) => {
    const c = install(t, { env: `${BASE}${line}LAST=1\n` });
    for (const answer of ['\n', 'n\n', 'what\n']) {
      const { status, said } = c.run(answer);
      assert.equal(status, 0, said);
      assert.ok(said.includes(`Use your subscription in place of the ${what} in .env? [y/N]`), said);
      assert.match(said, /Nothing changed\. Madison goes on with the/);
    }
    assert.doesNotMatch(c.calls(), /auth login/);
    assert.equal(c.dotenv(), `${BASE}${line}LAST=1\n`);

    const { status, said } = c.run('y\n');
    assert.equal(status, 0, said);
    assert.equal(c.dotenv(), `${BASE}${line.replace(/^(?=.)/gm, '# ')}LAST=1\n${NOTE}`, 'the line stays, with a # in front');
    assert.equal(statSync(join(c.dir, '.env')).mode & 0o777, 0o600);
    const order = ['auth login', 'process.exit(1)) subscription', 'compose up'].map((call) => c.calls().indexOf(call));
    assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], 'the login, then its proof, then the start');
    assert.match(c.calls(), /^compose up -d --no-deps --wait --wait-timeout 300 agent$/m, 'only the agent starts again');
    assert.equal(
      readFileSync(join(c.root, 'bin/env-at-restart'), 'utf8'),
      `MADISON_POSTGRES_PASSWORD=pw\nMADISON_PORT=3100\nLAST=1\n${NOTE}`,
    );
    // A second run has nothing to ask.
    assert.doesNotMatch(c.run().said, /\[y\/N\]/);
  });
}

test('.env changes only after Claude answered with the new login: a refused one, or no answer, leaves the key in use', (t) => {
  const env = `${BASE}ANTHROPIC_API_KEY=${API_KEY}\n\nLAST=1`;
  for (const [proof, line] of [
    ['refused', /Claude does not accept this login, so Madison goes on with the API key in \.env\./],
    ['unclear', /Madison could not check the login now, so it goes on with the API key in \.env\./],
    [null, /Madison could not check the login now/],
    // A service from before this check answers with the login in use.
    ['ok api_key settings undefined', /Madison could not check the login now/],
  ]) {
    const c = install(t, { env, proof });
    const { status, said } = c.run('y\n');
    assert.equal(status, 1, said);
    assert.match(said, line);
    assert.doesNotMatch(said, /is off now/);
    assert.equal(c.dotenv(), env);
    assert.doesNotMatch(c.calls(), /compose up/, 'the agent goes on');
  }
});

test('an agent that does not start without the key starts again with it', (t) => {
  // An empty line and no end of line at the end: the file comes back byte for byte.
  const env = `${BASE}ANTHROPIC_API_KEY=${API_KEY}\n\nLAST=1`;
  for (const [restart, off] of [
    [[1, 0], false],
    [[1], true],
  ]) {
    const c = install(t, { env, restart });
    const { status, said } = c.run('y\n');
    assert.equal(status, 1);
    assert.match(said, /the agent did not start without the API key, so \.env has it again\./);
    assert.equal(said.includes('The agent can be off. Run scripts/setup to start it.'), off);
    assert.equal(c.dotenv(), env);
    assert.equal(statSync(join(c.dir, '.env')).mode & 0o777, 0o600);
    assert.equal(c.calls().match(/--no-deps/g).length, 2);
    assert.match(readFileSync(join(c.root, 'bin/env-at-restart'), 'utf8'), /^ANTHROPIC_API_KEY=/m, 'the last start has the key');
  }
});

test('a later scripts/setup asks for no other Claude login, and takes a key only with --yes', (t) => {
  const c = install(t, { env: null });
  assert.equal(c.run(null, ['--yes', '--no-start']).status, 0);
  assert.match(c.run(null, ['--yes', '--no-start']).said, /your Claude login is missing in \.env/);
  assert.equal(c.run().status, 0);
  const before = c.dotenv();
  for (const [input, args, more] of [
    [null, ['--yes', '--no-start'], {}],
    ['\n\n\n', ['--no-start'], { ANTHROPIC_API_KEY: API_KEY }],
  ]) {
    const { status, said } = c.run(input, args, more);
    assert.equal(status, 0, said);
    assert.match(said, /Claude login: your Claude subscription\. To log in again: scripts\/setup --claude-login/);
    assert.equal(said.includes('The Claude login of this terminal is not used.'), input !== null);
    assert.doesNotMatch(said, /login is missing/);
    assert.equal(c.dotenv(), before);
  }
  // With --yes, a key of the terminal is an answer: it is saved, and wins.
  const { status, said } = c.run(null, ['--yes', '--no-start'], { ANTHROPIC_API_KEY: API_KEY });
  assert.equal(status, 0, said);
  assert.match(said, /Claude login saved/);
  assert.equal(c.dotenv(), `${before.replace(NOTE, '')}ANTHROPIC_API_KEY=${API_KEY}\n`);
});

test('a login that does not finish changes nothing: .env stays, and the agent is not started again', (t) => {
  const env = `${BASE}ANTHROPIC_API_KEY=${API_KEY}\n`;
  const c = install(t, { env, login: 1 });
  const { status, said } = c.run('y\n');
  assert.equal(status, 1);
  assert.match(said, /the login did not finish\. Nothing changed\. Run the same command to try again\./);
  assert.equal(c.dotenv(), env);
  assert.doesNotMatch(c.calls(), /compose up/);
});

for (const [slow, off] of [
  ['login', false],
  ['proof', false],
  ['start', true],
  ['check', true],
])
  for (const signal of ['SIGHUP', 'SIGINT'])
    test(`${signal} in the step "${slow}" leaves .env whole, with ${off ? 'the login that Claude accepted' : 'the key in use'}`, async (t) => {
      const env = `${BASE}ANTHROPIC_API_KEY=${API_KEY}\n`;
      const c = install(t, { env, slow });
      const child = spawn(join(c.dir, 'scripts/setup'), ['--claude-login'], {
        ...c.options,
        env: { ...c.options.env, MADISON_SETUP_TEST_ANSWERS: '1' },
        stdio: ['pipe', 'pipe', 'ignore'],
        detached: true,
      });
      let said = '';
      child.stdout.on('data', (data) => (said += data));
      child.stdin.end('y\n');
      const ended = new Promise((resolve) => child.on('exit', resolve));
      for (let i = 0; i < 400 && !existsSync(join(c.root, 'bin/asks')); i++) await new Promise((resolve) => setTimeout(resolve, 25));
      assert.ok(existsSync(join(c.root, 'bin/asks')), 'the step runs');
      // As a closed terminal and Ctrl+C do: to the whole group.
      process.kill(-child.pid, signal);
      assert.equal(await ended, 130);
      assert.equal(c.dotenv(), off ? `${BASE}# ANTHROPIC_API_KEY=${API_KEY}\n${NOTE}` : env);
      assert.equal(said.includes('The agent can be off.'), slow === 'start', said);
      assert.deepEqual(c.leftovers(), []);
      writeFileSync(join(c.root, 'bin/docker'), docker({}));
      assert.equal(c.run('y\n').status, 0);
    });

test('what the agent says after the login is what the person reads', (t) => {
  for (const [state, status, line] of [
    ['needed login null refused', 1, /Claude does not accept this login\. Check that your plan has Claude Code/],
    ['needed api_key app refused', 0, /the API key that is saved in Madison is used/],
    ['ok api_key app works', 0, /the API key that is saved in Madison is used: remove it there to use your subscription/],
    ['ok token settings works', 1, /Madison still uses another Claude login, from the settings of the agent/],
    ['needed token settings refused', 1, /Madison still uses another Claude login, from the settings of the agent/],
    ['ok other null works', 0, /Madison uses another Claude login/],
    ['ok login null unclear', 0, /Logged in\. Madison could not check it now\./],
    ['needed login null unclear', 0, /Logged in\. Madison could not check it now\./],
    ['needed null null null', 0, /Madison does not see the login yet\./],
    ['needed other null refused', 1, /Madison uses another Claude login, and Claude does not accept that one/],
    ['ok null null works', 0, /Logged in\. Claude answered\./],
    [null, 0, /Logged in\. Madison could not check it now\./],
  ]) {
    const answer = install(t, { state }).run();
    assert.equal(answer.status, status, answer.said);
    assert.match(answer.said, line);
  }
});

test('an agent that still has a login that .env no longer has starts again, and the new login is not blamed', (t) => {
  for (const old of ['needed token settings refused', 'ok api_key settings works', 'ok token settings unclear']) {
    const c = install(t, { old });
    const { status, said } = c.run();
    assert.equal(status, 0, said);
    assert.match(said, /Logged in\. Madison uses your Claude subscription\./);
    assert.doesNotMatch(said, /does not accept/);
    assert.equal(c.calls().match(/--no-deps/g).length, 1);
    assert.equal(c.dotenv(), BASE + NOTE);
  }
  // It has it from somewhere else: one new start, and no note that Madison is on the subscription.
  const c = install(t, { state: 'needed token settings refused' });
  assert.equal(c.run().status, 1);
  assert.equal(c.calls().match(/--no-deps/g).length, 1);
  assert.equal(c.dotenv(), BASE);
});

test('a Madison that is off is started first', (t) => {
  const c = install(t, { running: false });
  assert.equal(c.run().status, 0);
  assert.ok(c.calls().indexOf('compose up -d --wait') < c.calls().indexOf('auth login') && c.calls().includes('compose up -d --wait'));
});

test('it stops before the login when it cannot work, with one line', (t) => {
  const cases = [
    [install(t, { env: null }), '', ['--claude-login'], /Madison is not set up here yet/],
    [install(t, { env: 'MADISON_PORT=3100\n' }), '', ['--claude-login'], /Madison is not set up here yet/],
    [install(t), null, ['--claude-login'], /the login needs a person: run it in a terminal/],
    [install(t), '', ['--claude-login', '--yes'], /--claude-login only logs in to Claude: use it alone/],
  ];
  const team = install(t);
  writeFileSync(join(team.dir, '.env.claude'), 'CLAUDE_CODE_USE_BEDROCK=1\n');
  cases.push([team, '', ['--claude-login'], /\.env\.claude has a Claude login, and it wins/]);
  for (const [c, input, args, line] of cases) {
    const { status, said } = c.run(input, args);
    assert.equal(status, 1, said);
    assert.match(said, line);
    assert.doesNotMatch(c.calls(), /auth login/);
  }
});

test('an .env.claude with only a model in it is no login: the login goes on', (t) => {
  const c = install(t);
  writeFileSync(join(c.dir, '.env.claude'), 'DEFAULT_MODEL=claude-opus-5-6\n# ANTHROPIC_API_KEY=\nCLAUDE_CODE_USE_BEDROCK=0\n');
  const { status, said } = c.run();
  assert.equal(status, 0, said);
  assert.match(c.calls(), /auth login/);
});

test('an .env that is a link stays a link, and its file is changed', (t) => {
  const c = install(t, { env: `${BASE}ANTHROPIC_API_KEY=${API_KEY}\n` });
  mkdirSync(join(c.root, 'keep'));
  renameSync(join(c.dir, '.env'), join(c.root, 'keep/madison.env'));
  symlinkSync('../keep/madison.env', join(c.dir, '.env'));
  assert.equal(c.run('yes\n').status, 0);
  assert.equal(readFileSync(join(c.root, 'keep/madison.env'), 'utf8'), `${BASE}# ANTHROPIC_API_KEY=${API_KEY}\n${NOTE}`);
  assert.equal(execFileSync('readlink', [join(c.dir, '.env')], { encoding: 'utf8' }).trim(), '../keep/madison.env');
  assert.deepEqual(readdirSync(join(c.root, 'keep')), ['madison.env']);
});

/** The commands that setup writes for the page. */
const written = (c, name) => new RegExp(`^${name}='(.*)'$`, 'm').exec(c.dotenv())?.[1] ?? null;
const command = (c) => written(c, 'MADISON_LOGIN_COMMAND');
const update = (c) => written(c, 'MADISON_UPDATE_COMMAND');
/** Makes the folder a clone: on this branch, or on no branch, as after a clone of a tag. */
function clone(c, branch = null) {
  const git = (...args) =>
    execFileSync('git', ['-C', c.dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { env: c.options.env });
  git('init', '-q', '-b', branch ?? 'main');
  if (branch) return;
  git('commit', '-q', '--allow-empty', '-m', 'A release');
  git('checkout', '-q', '--detach');
}

test('setup writes the command that fits the install, which works from any folder, and corrects it when the folder moved', (t) => {
  const c = install(t, { env: null });
  const setup = (more) => {
    const { status, said } = c.run(null, ['--yes', '--no-start'], more);
    assert.equal(status, 0, said);
  };
  setup();
  // The folder of the test has a space.
  assert.equal(command(c), `"${c.dir}/scripts/setup" --claude-login`);
  const ran = spawnSync('sh', ['-c', command(c)], { ...c.options, cwd: '/', input: '' });
  assert.match(ran.stderr, /the login needs a person: run it in a terminal/, 'a shell finds it');
  const before = c.dotenv();
  setup();
  assert.equal(c.dotenv(), before, 'a second run changes nothing');

  setup({ MADISON_LAUNCHER: 'npx' });
  assert.equal(command(c), `npx @zernio/madison claude-login --dir "${c.dir}"`);
  setup({ MADISON_LAUNCHER: 'npx', HOME: c.root });
  assert.equal(command(c), 'npx @zernio/madison claude-login', 'the default folder needs no --dir');
  assert.equal(c.dotenv().match(/^MADISON_LOGIN_COMMAND=/gm).length, 1);
});

test('a folder whose name a shell reads in another way gives no command', (t) => {
  const c = install(t, { env: null, folder: 'a $(touch x) b' });
  const { status, said } = c.run(null, ['--yes', '--no-start']);
  assert.equal(status, 0, said);
  assert.equal(command(c), null);
});

test('setup writes the command of the update that fits how the folder was made', (t) => {
  const c = install(t, { env: null });
  const setup = (more) => {
    const { status, said } = c.run(null, ['--yes', '--no-start'], more);
    assert.equal(status, 0, said);
  };
  setup();
  assert.equal(update(c), null, 'files that are no clone and no release: the page shows the guide');

  // A clone. The folder of the test has a space.
  clone(c);
  setup();
  const steps = `cd "${c.dir}" && scripts/backup && git describe --tags --always && git fetch --tags && git checkout {version} && scripts/setup`;
  assert.equal(update(c), steps);
  const before = c.dotenv();
  setup();
  assert.equal(c.dotenv(), before, 'a second run changes nothing');

  // The files of a release, from npx or from curl: with the same command, also when a person runs scripts/setup by hand.
  writeFileSync(
    join(c.dir, '.madison-release'),
    `${/MADISON_VERSION:-([0-9.]+)/.exec(readFileSync(join(c.dir, 'compose.yaml'), 'utf8'))[1]}\n`,
  );
  setup();
  assert.equal(update(c), `npx @zernio/madison@latest update --dir "${c.dir}"`);
  assert.equal(c.dotenv().match(/^MADISON_UPDATE_COMMAND=/gm).length, 1);
  // What a shell makes of it: the folder is one word.
  const words = spawnSync('sh', ['-c', `npx() { printf '%s\\n' "$@"; }; ${update(c)}`], { ...c.options, cwd: '/', encoding: 'utf8' });
  assert.deepEqual(words.stdout.split('\n').slice(0, -1), ['@zernio/madison@latest', 'update', '--dir', c.dir]);
});

test('with no Node, the files of a release give no command of the update, which needs it: the page shows the guide', (t) => {
  const c = install(t, { env: null });
  // The published images are for the user 1000.
  writeFileSync(join(c.root, 'bin/id'), '#!/bin/sh\necho 1000\n', { mode: 0o755 });
  // Every program of this computer, but for the ones of Node.
  const tools = join(c.root, 'tools');
  mkdirSync(tools);
  for (const folder of process.env.PATH.split(':').filter((one) => one && existsSync(one)))
    for (const name of readdirSync(folder))
      if (!/^(node|npm|npx|corepack)$/.test(name) && !existsSync(join(tools, name)))
        try {
          symlinkSync(join(folder, name), join(tools, name));
        } catch {
          // The name is there already, as a link to nothing.
        }
  writeFileSync(
    join(c.dir, '.madison-release'),
    `${/MADISON_VERSION:-([0-9.]+)/.exec(readFileSync(join(c.dir, 'compose.yaml'), 'utf8'))[1]}\n`,
  );
  const { status, said } = c.run(null, ['--yes', '--no-start'], { PATH: `${join(c.root, 'bin')}:${tools}` });
  assert.equal(status, 0, said);
  assert.equal(update(c), null);
});

// The published images are for the user 1000. Another user says in the environment that images for them are there.
for (const user of [1000, 1001])
  test(`the default folder of a release needs no --dir, as the user ${user}`, (t) => {
    const c = install(t, { env: null, folder: 'madison' });
    writeFileSync(join(c.root, 'bin/id'), `#!/bin/sh\necho ${user}\n`, { mode: 0o755 });
    writeFileSync(
      join(c.dir, '.madison-release'),
      `${/MADISON_VERSION:-([0-9.]+)/.exec(readFileSync(join(c.dir, 'compose.yaml'), 'utf8'))[1]}\n`,
    );
    const { status, said } = c.run(null, ['--yes', '--no-start'], {
      HOME: c.root,
      ...(user === 1000 ? {} : { MADISON_UID: String(user) }),
    });
    assert.equal(status, 0, said);
    assert.equal(update(c), 'npx @zernio/madison@latest update');
  });

for (const name of ['a $(touch x) b', 'a"b', "a'b", 'a`id`b', 'a\\b', 'a!b', 'a#b', 'a\nb', 'a\u001b[31mb'])
  test(`a folder with ${JSON.stringify(name)} in its name gives no command to paste`, (t) => {
    const c = install(t, { env: null, folder: name });
    clone(c);
    const { status, said } = c.run(null, ['--yes', '--no-start']);
    assert.equal(status, 0, said);
    assert.equal(update(c), null);
    assert.equal(command(c), null);
  });

test('a folder with ; & | ( ) or * in its name stays one word of the command', (t) => {
  const c = install(t, { env: null, folder: 'a; touch x & (b) | * ~' });
  clone(c);
  assert.equal(c.run(null, ['--yes', '--no-start']).status, 0);
  const [cd] = update(c).split(' && scripts/backup');
  assert.equal(
    spawnSync('sh', ['-c', `${cd} && pwd`], {
      ...c.options,
      cwd: '/',
      encoding: 'utf8',
    }).stdout.trim(),
    c.dir,
  );
});

test('a clone on main gets its new version with git pull; any other branch, or a .git that git cannot read, gives no command', (t) => {
  const commandOf = (make) => {
    const c = install(t, { env: null });
    make(c);
    const { status, said } = c.run(null, ['--yes', '--no-start']);
    assert.equal(status, 0, said);
    return update(c)?.replace(c.dir, 'F') ?? null;
  };
  assert.equal(
    commandOf((c) => clone(c, 'main')),
    'cd "F" && scripts/backup && git describe --tags --always && git pull && scripts/setup',
  );
  assert.equal(
    commandOf((c) => clone(c, 'mine')),
    null,
  );
  assert.equal(
    commandOf((c) => mkdirSync(join(c.dir, '.git'))),
    null,
  );
});
