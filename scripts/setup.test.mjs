/**
 * Tests of scripts/setup, in a small copy of what it needs. No Docker: a `docker` that only answers about the volume.
 *
 *   node --test scripts/setup.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseEnv } from 'node:util';
import { checkConfig } from '@madison/config';

const REPO = join(import.meta.dirname, '..');
// In parts, so that the secret scan does not take a made-up token for a real one.
const PREFIX = ['sk', 'ant'].join('-');
const TOKEN = `${PREFIX}-oat01-abcdefghijklmnopqrstuvwxyz0123456789`;
const API_KEY = `${PREFIX}-api03-abcdefghijklmnopqrstuvwxyz0123456789`;
/** The box at the end of the output: the command that starts Madison, and then the address of the web app. */
const START_BUILD = /Start: {2}docker compose up -d --build --wait +\|\n\| Open: {3}http:\/\/127\.0\.0\.1:\d+ +\|\n\+-+\+\n$/;
const START_PLAIN = /Start: {2}docker compose up -d --wait +\|\n\| Open: {3}http:\/\/127\.0\.0\.1:\d+ +\|\n\+-+\+\n$/;
/** The schema of packages/config (the `compose` part) accepts the .env that setup wrote. */
const schemaAccepts = (dir) => assert.deepEqual(checkConfig('compose', parseEnv(readFileSync(join(dir, '.env'), 'utf8'))), []);
const SECRETS = [
  'MADISON_AGENT_TOKEN',
  'MADISON_AGENT_CALLBACK_TOKEN',
  'BETTER_AUTH_SECRET',
  'MADISON_POSTGRES_PASSWORD',
  'MADISON_SECRET_KEY',
  'CRON_SECRET',
];

/** A clone with nothing set up. `docker`: what its `docker` does. The person's own git settings try to get in the way. */
function clone(t, { docker = 'echo other_postgres' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'madison setup '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'clone');
  for (const path of ['scripts/setup', '.env.example', 'compose.yaml', 'examples/company'])
    cpSync(join(REPO, path), join(dir, path), { recursive: true });
  const write = (path, text, mode = 0o644) => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
    chmodSync(join(root, path), mode);
  };
  write('bin/docker', `#!/bin/sh\n${docker}\n`, 0o755);
  // `claude setup-token` opens a browser and prints the token, which the person copies.
  write('bin/claude', `#!/bin/sh\necho 'Your token:'\necho ${TOKEN}\n`, 0o755);
  const hook = `#!/bin/sh\ntouch '${root}/hook-ran'\n`;
  write('hooks/pre-commit', hook, 0o755);
  write('hooks/post-commit', hook, 0o755);
  write('template/hooks/post-commit', hook, 0o755);
  write(
    'home/.gitconfig',
    `[user]\n\tname = The Person\n\temail = person@example.com\n[commit]\n\tgpgSign = true\n[gpg]\n\tprogram = false\n[init]\n\tdefaultBranch = trunk\n\ttemplateDir = ${root}/template\n[core]\n\thooksPath = ${root}/hooks\n\tautocrlf = true\n\tsafecrlf = true\n\texcludesFile = ${root}/ignore\n`,
  );
  write('ignore', 'CLAUDE.md\nknowledge/\n');
  write('home/.config/git/ignore', 'assets/\n');
  const env = {
    PATH: `${join(root, 'bin')}:${process.env.PATH}`,
    HOME: join(root, 'home'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_DEFAULT_REF_FORMAT: 'reftable',
  };
  const git = (...args) => execFileSync('git', ['-C', join(dir, 'company'), ...args], { env, encoding: 'utf8' }).trim();
  /** `input`: what the person types. It counts as a terminal here. `more`: more variables for the environment. */
  const runWith = ({ args = [], input, more = {}, start = false }) => {
    // Madison is not started here (no Docker): --no-start, unless a test is about the start.
    const { status, stdout, stderr } = spawnSync(join(dir, 'scripts/setup'), start ? args : ['--no-start', ...args], {
      env: { ...env, ...more, ...(input === undefined ? {} : { MADISON_SETUP_TEST_ANSWERS: '1' }) },
      input,
      encoding: 'utf8',
      cwd: root,
      // No run of setup takes this long: a test that waits for ever fails.
      timeout: 120_000,
    });
    const said = stdout + stderr;
    if (existsSync(join(dir, '.env')))
      for (const name of SECRETS) for (const value of values(name)) if (value) assert.ok(!said.includes(value), `it prints ${name}`);
    assert.deepEqual(
      readdirSync(dir).filter((name) => name.startsWith('company.')),
      [],
      'nothing is left behind',
    );
    assert.ok(!existsSync(join(root, 'hook-ran')), 'no hook runs');
    return { status, said };
  };
  const run = (...args) => runWith({ args });
  const values = (name) =>
    [...readFileSync(join(dir, '.env'), 'utf8').matchAll(new RegExp(`^${name}=(.*)$`, 'gm'))].map(([, value]) => value);
  /** Every file under a folder with its content, its mode and its times: the same before and after means untouched. */
  const state = (path) =>
    execFileSync('sh', ['-c', 'find . -exec ls -ldn {} + | sort -k9; find . -type f -exec cksum {} + | sort -k3'], {
      cwd: join(dir, path),
      encoding: 'utf8',
    });
  /** After a stop: no secret, no token, no port and no company folder were made. The lines for the build may be in .env, and nothing else. */
  const noSetup = (what = 'a stop') => {
    assert.ok(!existsSync(join(dir, 'company')), `${what}: no company folder`);
    if (!existsSync(join(dir, '.env'))) return;
    for (const name of [...SECRETS, 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'MADISON_PORT', 'MADISON_POSTGRES_PORT'])
      assert.deepEqual(values(name), [], `${what}: ${name} is not written`);
  };
  return { root, dir, write: (path, text) => write(`clone/${path}`, text), git, run, runWith, values, state, env, noSetup };
}

test('a git that does not run, as on a Mac without its developer tools, stops the set-up before its first question', (t) => {
  const { root, runWith, noSetup } = clone(t);
  writeFileSync(join(root, 'bin/git'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const { status, said } = runWith({ input: 'Acme Co\n' });
  assert.equal(status, 1, said);
  assert.match(said, /`git` is missing/);
  assert.doesNotMatch(said, /Company name|Writing files/);
  noSetup();
});

test('a git that does not run stops the set-up also where the company folder is there already, and leaves the folder as it was', (t) => {
  const { root, write, runWith, state } = clone(t);
  write('company/madison.yaml', 'name: Acme Co\n');
  const before = state('company');
  writeFileSync(join(root, 'bin/git'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const { status, said } = runWith({ input: '' });
  assert.equal(status, 1, said);
  assert.match(said, /`git` is missing/);
  assert.equal(state('company'), before);
});

test('an empty clone gets a company folder with one commit by Madison, and .env with new secrets', (t) => {
  const { dir, git, run, values, env } = clone(t);
  const { status, said } = run();
  assert.equal(status, 0, said);

  assert.equal(git('log', '--all', '--format=%an <%ae> %cn <%ce>'), 'Madison <madison@localhost> Madison <madison@localhost>');
  assert.equal(git('symbolic-ref', 'HEAD'), 'refs/heads/main');
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('remote'), '');
  assert.equal(git('ls-files'), execFileSync('git', ['ls-files', '.'], { cwd: join(REPO, 'examples/company'), encoding: 'utf8' }).trim());
  assert.equal(git('fsck', '--strict'), '');
  assert.ok(!readFileSync(join(dir, 'company/.git/config'), 'utf8').includes('reftable'), 'the older git of the container can read it');
  assert.equal(statSync(join(dir, 'company')).mode & 0o777, 0o755, 'the containers can read it');
  assert.equal(statSync(join(dir, 'company/madison.yaml')).mode & 0o044, 0o044);

  assert.equal(statSync(join(dir, '.env')).mode & 0o777, 0o600);
  for (const name of SECRETS) assert.match(values(name).join(), /^[0-9a-f]{64}$/, name);
  assert.equal(new Set(SECRETS.map((name) => values(name)[0])).size, SECRETS.length);
  schemaAccepts(dir);
  assert.ok(readFileSync(join(dir, '.env'), 'utf8').startsWith(readFileSync(join(dir, '.env.example'), 'utf8')));
  const uid = process.platform === 'linux' && process.getuid() !== 1000 ? [String(process.getuid())] : [];
  assert.deepEqual(values('MADISON_UID'), uid);
  assert.deepEqual(values('COMPOSE_FILE'), ['compose.yaml:compose.build.yaml'], 'this is no release');
  assert.match(said, START_BUILD);
  for (const name of ['Claude login is missing', 'docker compose up']) assert.ok(said.includes(name), name);
  assert.doesNotMatch(
    said,
    /MADISON_[A-Z_]+|CLAUDE_CODE_OAUTH_TOKEN|COMPOSE_FILE|ZERNIO_API_KEY/,
    `no name of a setting in the normal output: ${said}`,
  );
  assert.ok(!said.includes('Zernio API key in .env'), 'the key is pasted in the browser');
  assert.ok(!said.includes('MADISON_OWNER_EMAIL'), 'nobody types an email any more');

  // The person's own git works there as usual, and a second run changes nothing.
  execFileSync(
    'git',
    [
      '-C',
      join(dir, 'company'),
      '-c',
      'commit.gpgSign=false',
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'Mine',
    ],
    { env },
  );
  const before = readFileSync(join(dir, '.env'), 'utf8');
  assert.equal(run().status, 0);
  assert.equal(readFileSync(join(dir, '.env'), 'utf8'), before);
  assert.equal(git('log', '-1', '--format=%s'), 'Mine');
});

test('a company folder without git keeps its files and gets a history', (t) => {
  const { dir, write, git, run } = clone(t);
  write('company/madison.yaml', 'mine: true\n');
  write('company/knowledge/a.md', 'a\n');
  assert.equal(run().status, 0);
  assert.equal(git('ls-files'), 'knowledge/a.md\nmadison.yaml');
  assert.equal(readFileSync(join(dir, 'company/madison.yaml'), 'utf8'), 'mine: true\n');
  assert.equal(git('log', '--format=%an'), 'Madison');
  assert.equal(git('remote'), '');
});

for (const remote of [false, true]) {
  test(`a company folder with git ${remote ? 'and a remote' : 'and no remote'} is not touched`, (t) => {
    const { dir, write, git, run, state, env } = clone(t);
    write('company/madison.yaml', 'mine: true\n');
    execFileSync('git', ['init', '-q', '-b', 'work', join(dir, 'company')], { env });
    if (remote) git('remote', 'add', 'origin', 'https://example.com/company.git');
    const before = state('company');
    const { status, said } = run();
    assert.equal(status, 0, said);
    assert.equal(state('company'), before);
    assert.match(said, remote ? /stays as it is[^]*no branch origin\/main/ : /stays as it is[^]*no branch main/);
  });
}

test('an .env that is there keeps its lines, and gets only what is missing', (t) => {
  const { dir, write, run, values } = clone(t, { docker: 'echo madison_postgres' });
  write(
    '.env',
    'MADISON_POSTGRES_PASSWORD=\'old password\'\nMADISON_AGENT_TOKEN=\nMADISON_UID=77\nZERNIO_API_KEY=sk_mine\nexport BETTER_AUTH_SECRET="mine"\nMADISON_PORT=3100',
  );
  const { status, said } = run();
  assert.equal(status, 0, said);
  assert.deepEqual(values('MADISON_POSTGRES_PASSWORD'), ["'old password'"]);
  assert.deepEqual(values('MADISON_PORT'), ['3100']);
  assert.deepEqual(values('BETTER_AUTH_SECRET'), []);
  assert.deepEqual(values('MADISON_UID'), ['77']);
  assert.deepEqual(values('COMPOSE_FILE'), ['compose.yaml:compose.build.yaml'], 'the published images are for the user 1000');
  assert.match(said, START_BUILD);
  assert.match(values('MADISON_AGENT_TOKEN').at(-1), /^[0-9a-f]{64}$/);
  assert.match(values('MADISON_SECRET_KEY').join(), /^[0-9a-f]{64}$/);
  assert.equal(statSync(join(dir, '.env')).mode & 0o777, 0o600);
  assert.ok(!said.includes('ZERNIO_API_KEY') && !said.includes('old password'));
});

test('only a clone of the release that compose.yaml names uses the published images, and only for the user 1000', (t) => {
  const { dir, write, run, values, env } = clone(t);
  const repo = (...args) =>
    execFileSync(
      'git',
      [
        '-C',
        dir,
        '-c',
        'commit.gpgSign=false',
        '-c',
        'tag.gpgSign=false',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.safecrlf=false',
        ...args,
      ],
      { env: { ...env, GIT_DEFAULT_REF_FORMAT: 'files' } },
    );
  const version = /madison-web:\$\{MADISON_VERSION:-([^}]+)\}/.exec(readFileSync(join(dir, 'compose.yaml'), 'utf8'))[1];
  const setUp = (text) => {
    write('.env', text);
    const { status, said } = run();
    assert.equal(status, 0, said);
    const file = values('COMPOSE_FILE');
    assert.match(said, file.join().includes('compose.build.yaml') ? START_BUILD : START_PLAIN);
    return file;
  };
  const build = ['compose.yaml:compose.build.yaml'];
  repo('init', '-q');
  repo('commit', '-q', '--allow-empty', '-m', 'main');
  assert.deepEqual(setUp('MADISON_UID=1000\n'), build, 'main');
  repo('tag', 'v99.0.0');
  repo('tag', `v${version}-rc.1`);
  assert.deepEqual(setUp('MADISON_UID=1000\n'), build, 'a tag of another version');
  repo('tag', `v${version}`);
  assert.deepEqual(setUp('MADISON_UID=1000\n'), build, 'main, while its last commit has the tag of the release');
  repo('checkout', '-q', `v${version}`);
  assert.deepEqual(setUp('MADISON_UID="1000"\n'), [], 'the release');
  assert.deepEqual(setUp('MADISON_UID=77\n'), build, 'the release, for another user');
  assert.deepEqual(setUp('MADISON_UID=77\nCOMPOSE_FILE=mine.yaml\n'), ['mine.yaml'], 'what a person chose stays');
  repo('commit', '-q', '--allow-empty', '-m', 'after the release');
  assert.deepEqual(setUp('MADISON_UID=1000\n'), build, 'a commit after the release');
});

test('in a Windows shell, Compose learns that `:` separates the files', (t) => {
  const { root, run, values } = clone(t);
  writeFileSync(join(root, 'bin/uname'), '#!/bin/sh\necho MINGW64_NT-10.0\n');
  chmodSync(join(root, 'bin/uname'), 0o755);
  assert.equal(run().status, 0);
  assert.deepEqual([values('COMPOSE_FILE'), values('COMPOSE_PATH_SEPARATOR')], [['compose.yaml:compose.build.yaml'], [':']]);
});

for (const [what, docker, says] of [
  ['there is a database whose password is not in .env', 'echo madison_postgres', /no database password/],
  ['Docker does not answer', 'exit 1', /Docker does not answer/],
]) {
  test(`${what}: it stops before anything changes`, (t) => {
    const { dir, run, noSetup, values } = clone(t, { docker });
    const { status, said } = run();
    assert.equal(status, 1);
    assert.match(said, says);
    if (docker.includes('postgres'))
      assert.ok(
        [dir, realpathSync(dir)].some((at) => said.includes(` in ${at}: it copies`)),
        said,
      );
    noSetup();
    assert.deepEqual(values('COMPOSE_FILE'), ['compose.yaml:compose.build.yaml'], 'the build line is written before the stop');
  });
}

test('a company folder that is part of another repository, or that another run works on, is not touched', (t) => {
  const { root, dir, run, env } = clone(t);
  const outer = join(root, 'outer');
  mkdirSync(join(outer, 'company'), { recursive: true });
  writeFileSync(join(outer, 'company/madison.yaml'), 'mine: true\n');
  execFileSync('git', ['init', '-q', outer], { env: { ...env, GIT_DEFAULT_REF_FORMAT: 'files' } });
  execFileSync('git', ['-C', outer, '-c', 'core.safecrlf=false', 'add', '-A'], { env });
  writeFileSync(join(dir, '.env'), `MADISON_COMPANY_DIR=${outer}/company\n`);
  const { status, said } = run();
  assert.equal(status, 1);
  assert.match(said, /part of another git repository/);
  assert.deepEqual(readdirSync(join(outer, 'company')), ['madison.yaml']);

  mkdirSync(join(dir, 'company.setup.running'));
  const second = spawnSync(join(dir, 'scripts/setup'), ['--company'], { env, encoding: 'utf8' });
  assert.match(second.stderr, /another scripts\/setup runs/);
  assert.ok(existsSync(join(dir, 'company.setup.running')) && !existsSync(join(dir, 'company')));
});

test('MADISON_COMPANY_DIR in .env names the folder, also with a space; a link to an empty folder stays a link', (t) => {
  const { root, dir, write, run } = clone(t);
  write('.env', 'MADISON_COMPANY_DIR="../my company/"\n');
  assert.equal(run().status, 0);
  assert.ok(existsSync(join(root, 'my company/.git/HEAD')) && !existsSync(join(dir, 'company')));

  mkdirSync(join(root, 'elsewhere'));
  writeFileSync(join(root, 'elsewhere/.DS_Store'), 'the Finder made this');
  symlinkSync(join(root, 'elsewhere'), join(dir, 'company'));
  assert.equal(run('--company').status, 0, '--company is for ./company, without .env');
  assert.ok(lstatSync(join(dir, 'company')).isSymbolicLink());
  assert.ok(existsSync(join(root, 'elsewhere/madison.yaml')) && existsSync(join(root, 'elsewhere/.git/HEAD')));
  assert.equal(statSync(join(root, 'elsewhere')).mode & 0o777, 0o755, 'the containers can read it here too');
  assert.equal(statSync(join(root, 'elsewhere/madison.yaml')).mode & 0o044, 0o044);
});

test('--company makes no .env, and a failure leaves nothing', (t) => {
  const { dir, root, run, noSetup } = clone(t);
  assert.equal(run('--company').status, 0);
  assert.ok(existsSync(join(dir, 'company/.git/HEAD')) && !existsSync(join(dir, '.env')));
  assert.equal(run('--all').status, 1);

  rmSync(join(dir, 'company'), { recursive: true });
  writeFileSync(
    join(root, 'bin/git'),
    '#!/bin/sh\ncase "$*" in *commit\\ -q*) exit 1;; esac\nexec /usr/bin/env PATH="${PATH#*:}" git "$@"\n',
  );
  chmodSync(join(root, 'bin/git'), 0o755);
  assert.notEqual(run().status, 0);
  noSetup('a failed commit');
});

/** The text of a box, with the lines that it folded joined again. */
const unbox = (said) => said.replace(/ *\|\n\| */g, ' ');

/** What the person's own commits in a company folder look like: no signing, no hooks. */
const commitIn = (folder, env, ...args) =>
  execFileSync(
    'git',
    ['-C', folder, '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.safecrlf=false', ...args],
    { env: { ...env, GIT_DEFAULT_REF_FORMAT: 'files' }, encoding: 'utf8' },
  ).trim();
const NAME = "Ben & Jerry's Bikes";

test('--yes asks nothing: the answers come from the environment, and a second run changes nothing', (t) => {
  const { dir, git, run, runWith, values } = clone(t);
  const { status, said } = runWith({
    args: ['--yes'],
    more: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN, MADISON_COMPANY_NAME: NAME, MADISON_PORT: '3100', MADISON_POSTGRES_PORT: '5440' },
  });
  assert.equal(status, 0, said);
  assert.ok(!said.includes(TOKEN), 'the token is never shown');
  assert.deepEqual(values('CLAUDE_CODE_OAUTH_TOKEN'), [TOKEN]);
  assert.deepEqual([values('MADISON_PORT'), values('MADISON_POSTGRES_PORT')], [['3100'], ['5440']]);
  schemaAccepts(dir);
  assert.equal(statSync(join(dir, '.env')).mode & 0o777, 0o600);
  assert.match(
    readFileSync(join(dir, 'company/madison.yaml'), 'utf8'),
    /^workspace:\n {2}# .*\n {2}id: 'ben-jerry-s-bikes'\n {2}name: 'Ben & Jerry''s Bikes'\n/m,
  );
  assert.ok(readFileSync(join(dir, 'company/CLAUDE.md'), 'utf8').includes("Workspace id in Madison's database: `ben-jerry-s-bikes`"));
  assert.equal(git('log', '--format=%s'), 'Company name\nThe company folder at the start');
  assert.equal(git('log', '-1', '--format=%an'), 'Madison');
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(statSync(join(dir, 'company/madison.yaml')).mode & 0o044, 0o044, 'the containers can read it');
  assert.ok(!/Claude login|company's name|workspace/.test(said.split('Next:')[1].split('\n+-')[0]), said);
  assert.ok(said.includes('http://127.0.0.1:3100'));

  const before = [readFileSync(join(dir, '.env'), 'utf8'), git('rev-parse', 'HEAD')];
  const again = runWith({ args: ['--yes'] });
  assert.equal(again.status, 0, again.said);
  assert.deepEqual([readFileSync(join(dir, '.env'), 'utf8'), git('rev-parse', 'HEAD')], before);
  assert.equal(git('status', '--porcelain'), '');
  assert.match(again.said, /The secrets are there already/);
  // A run without answers in the environment is no question either, also with no flag: its input is no terminal.
  assert.equal(run().status, 0);
  assert.deepEqual([readFileSync(join(dir, '.env'), 'utf8'), git('rev-parse', 'HEAD')], before);
});

test('with no answer in the environment, it asks nothing and lists what is missing', (t) => {
  const { dir, git, runWith, values } = clone(t);
  const { status, said } = runWith({ args: ['--yes'] });
  assert.equal(status, 0, said);
  assert.ok(!said.includes('Paste') && !said.includes('?'), said);
  assert.deepEqual(values('CLAUDE_CODE_OAUTH_TOKEN'), []);
  assert.equal(git('log', '--format=%s'), 'The company folder at the start');
  assert.match(said, /Claude login is missing[^]*company's name is missing/);
  assert.equal(statSync(join(dir, '.env')).mode & 0o777, 0o600);
  // MADISON_SETUP_NONINTERACTIVE=1 is the same as --yes, also when the person types.
  const second = runWith({ input: '', more: { MADISON_SETUP_NONINTERACTIVE: '1' } });
  assert.equal(second.status, 0, second.said);
  assert.ok(!second.said.includes('Paste'));
});

test('a token with the wrong format is refused, and nothing changes', (t) => {
  for (const wrong of [
    `${PREFIX}-api03-abcdefghijklmnopqrstuvwxyz`,
    `${PREFIX}-oat01-has a space in it 1234567`,
    `${PREFIX}-oat01`,
    `${PREFIX}-oat01-abcdefghijklmnopq"rstuvw`,
  ]) {
    const { runWith, noSetup } = clone(t);
    const { status, said } = runWith({ args: ['--yes'], more: { CLAUDE_CODE_OAUTH_TOKEN: wrong } });
    assert.equal(status, 1, wrong);
    assert.match(said, /not the token of `claude setup-token`/);
    noSetup(wrong);
  }
});

test('in a terminal: choice 2 runs `claude setup-token`, the person pastes the token, and a second run asks nothing', (t) => {
  const { dir, git, runWith, values } = clone(t);
  const { status, said } = runWith({ input: `2\ny\n${TOKEN}\nBen & Jerry's Bikes\n` });
  assert.equal(status, 0, said);
  assert.match(said, /Run `claude setup-token` now\? \[Y\/n\] Your token:/);
  assert.equal(said.split(TOKEN).length - 1, 1, 'only `claude` shows the token, and the script does not read its output');
  assert.deepEqual(values('CLAUDE_CODE_OAUTH_TOKEN'), [TOKEN]);
  assert.deepEqual(values('ANTHROPIC_API_KEY'), []);
  assert.match(said, /2\) The token of your Claude subscription[^\n]*personal use by the one person who runs Madison/);
  assert.equal(statSync(join(dir, '.env')).mode & 0o777, 0o600);
  assert.equal(git('log', '--format=%s'), 'Company name\nThe company folder at the start');
  assert.match(readFileSync(join(dir, 'company/madison.yaml'), 'utf8'), /id: 'ben-jerry-s-bikes'\n {2}name: 'Ben & Jerry''s Bikes'/);
  assert.ok(!said.split('Next:')[1].split('\n+-')[0].includes('Claude login'));

  const before = [readFileSync(join(dir, '.env'), 'utf8'), git('rev-parse', 'HEAD')];
  const again = runWith({ input: 'y\nsomething else\n' });
  assert.equal(again.status, 0, again.said);
  assert.ok(!/Paste|Your company's name|\[Y\/n\]/.test(again.said), again.said);
  assert.deepEqual([readFileSync(join(dir, '.env'), 'utf8'), git('rev-parse', 'HEAD')], before);
  assert.equal(git('status', '--porcelain'), '');
});

test('in a terminal: a wrong token asks again, an empty answer waits, and three wrong ones stop', (t) => {
  const first = clone(t);
  const one = first.runWith({ input: `2\nn\nnot a token\n${TOKEN}\n\n` });
  assert.equal(one.status, 0, one.said);
  assert.match(one.said, /That is not the token/);
  assert.ok(!one.said.includes(TOKEN), 'what the person pastes is not shown');
  assert.deepEqual(first.values('CLAUDE_CODE_OAUTH_TOKEN'), [TOKEN]);
  assert.equal(first.git('log', '--format=%s'), 'The company folder at the start', 'no name, no commit');
  assert.match(one.said, /company's name is missing/);

  const second = clone(t);
  const two = second.runWith({ input: '2\nn\n\nMy Shop\n' });
  assert.equal(two.status, 0, two.said);
  assert.deepEqual(second.values('CLAUDE_CODE_OAUTH_TOKEN'), []);
  assert.match(two.said, /Claude login is missing/);
  assert.match(readFileSync(join(second.dir, 'company/madison.yaml'), 'utf8'), /id: 'my-shop'\n {2}name: 'My Shop'/);

  const third = clone(t);
  const three = third.runWith({ input: `2\nn\na\n${PREFIX}-api03-abcdefghijklmnopqrstuvwx\n${PREFIX}-oat01 \nMy Shop\n` });
  assert.equal(three.status, 1);
  assert.match(three.said, /Stopped: three tokens that are not right/);
  third.noSetup('three wrong tokens');
});

test('in a terminal: the API key is the first choice and the default; it is hidden, checked, and written in .env with mode 600', (t) => {
  const { dir, git, runWith, values } = clone(t);
  const { status, said } = runWith({ input: `\n${API_KEY}\nMy Shop\n` });
  assert.equal(status, 0, said);
  assert.match(said, /1\) An Anthropic API key\. Recommended\.\n[^]*2\) The token of your Claude subscription/);
  assert.match(said, /Paste the API key here/);
  assert.ok(!said.includes(API_KEY), 'what the person pastes is not shown');
  assert.deepEqual(values('ANTHROPIC_API_KEY'), [API_KEY]);
  assert.deepEqual(values('CLAUDE_CODE_OAUTH_TOKEN'), []);
  assert.equal(statSync(join(dir, '.env')).mode & 0o777, 0o600);
  assert.ok(!said.split('Next:')[1].split('\n+-')[0].includes('Claude login'));
  assert.equal(git('status', '--porcelain'), '');
  schemaAccepts(dir);
  // "1" is the same as the default, and a second run asks nothing.
  const before = readFileSync(join(dir, '.env'), 'utf8');
  const again = runWith({ input: '1\nsomething else\n' });
  assert.equal(again.status, 0, again.said);
  assert.ok(!/Paste|Which one/.test(again.said), again.said);
  assert.equal(readFileSync(join(dir, '.env'), 'utf8'), before);
});

test('in a terminal: a wrong key asks again, an empty answer waits, a wrong choice asks again, and three wrong keys stop', (t) => {
  const first = clone(t);
  const one = first.runWith({ input: `1\nnot a key\n${TOKEN}\n${API_KEY}\n\n` });
  assert.equal(one.status, 0, one.said);
  assert.match(one.said, /That is not an Anthropic API key/);
  assert.deepEqual(first.values('ANTHROPIC_API_KEY'), [API_KEY], 'the token of a subscription is not an API key');
  assert.deepEqual(first.values('CLAUDE_CODE_OAUTH_TOKEN'), []);

  const second = clone(t);
  const two = second.runWith({ input: '\n\nMy Shop\n' });
  assert.equal(two.status, 0, two.said);
  assert.deepEqual(second.values('ANTHROPIC_API_KEY'), []);
  assert.match(two.said, /Claude login is missing/);

  const third = clone(t);
  const three = third.runWith({ input: `\na\n${TOKEN}\n${PREFIX}-api03 \nMy Shop\n` });
  assert.equal(three.status, 1);
  assert.match(three.said, /Stopped: three keys that are not right/);
  third.noSetup('three wrong keys');

  const fourth = clone(t);
  const four = fourth.runWith({ input: `x\n3\n2\nn\n${TOKEN}\n\n` });
  assert.equal(four.status, 0, four.said);
  assert.equal(four.said.split('Type 1 or 2.').length - 1, 2);
  assert.deepEqual(fourth.values('CLAUDE_CODE_OAUTH_TOKEN'), [TOKEN]);

  const fifth = clone(t);
  const five = fifth.runWith({ input: 'a\nb\nc\n\n' });
  assert.equal(five.status, 0, five.said);
  assert.match(five.said, /Claude login is missing/);
  assert.deepEqual(fifth.values('ANTHROPIC_API_KEY'), []);
});

test('non-interactive: ANTHROPIC_API_KEY is taken, checked, and never shown; the token of a subscription is no API key', (t) => {
  const { dir, runWith, values } = clone(t);
  const { status, said } = runWith({ args: ['--yes'], more: { ANTHROPIC_API_KEY: API_KEY } });
  assert.equal(status, 0, said);
  assert.match(said, /\[ok\] Claude login: taken from ANTHROPIC_API_KEY/);
  assert.ok(!said.includes(API_KEY));
  assert.deepEqual(values('ANTHROPIC_API_KEY'), [API_KEY]);
  assert.equal(statSync(join(dir, '.env')).mode & 0o777, 0o600);
  assert.ok(!said.includes('Claude login is missing'));
  schemaAccepts(dir);

  // A key of another kind is taken too: there is no list of kinds.
  const other = clone(t);
  const key = `${PREFIX}-usr-abcdefghijklmnopqrstuvwxyz0123456789`;
  const taken = other.runWith({ args: ['--yes'], more: { ANTHROPIC_API_KEY: key } });
  assert.equal(taken.status, 0, taken.said);
  assert.deepEqual(other.values('ANTHROPIC_API_KEY'), [key]);
  assert.ok(!taken.said.includes(key));

  for (const wrong of [
    TOKEN,
    `${PREFIX}-admin01-abcdefghijklmnopqrstuvwxyz`,
    `${PREFIX}-api03-has a space in it 1234567`,
    `${PREFIX}-`,
    'sk-other-abcdefghijklmnopqrstuvwxyz',
    `${PREFIX}-api03-abcdefghijklmnopq"rstuvw`,
  ]) {
    const c = clone(t);
    const r = c.runWith({ args: ['--yes'], more: { ANTHROPIC_API_KEY: wrong } });
    assert.equal(r.status, 1, wrong);
    assert.match(r.said, /ANTHROPIC_API_KEY is not an Anthropic API key/);
    if (wrong === TOKEN) assert.match(r.said, /It is the token of a Claude subscription/);
    if (wrong.includes('admin01')) assert.match(r.said, /It is an Admin API key, which cannot call Claude/);
    c.noSetup(wrong);
  }
});

test('in a terminal: an ANTHROPIC_API_KEY of the terminal is a question, not an answer; one of another form is not used and stops nothing', (t) => {
  const yes = clone(t);
  const one = yes.runWith({ input: '\nMy Shop\n', more: { ANTHROPIC_API_KEY: API_KEY } });
  assert.equal(one.status, 0, one.said);
  assert.match(one.said, /This terminal has an ANTHROPIC_API_KEY\. Use it for Madison\?/);
  assert.deepEqual(yes.values('ANTHROPIC_API_KEY'), [API_KEY]);
  assert.ok(!one.said.includes(API_KEY));

  const no = clone(t);
  const two = no.runWith({ input: 'n\n2\nn\n\nMy Shop\n', more: { ANTHROPIC_API_KEY: API_KEY } });
  assert.equal(two.status, 0, two.said);
  assert.match(two.said, /Which one\?/);
  assert.deepEqual(no.values('ANTHROPIC_API_KEY'), []);
  assert.match(two.said, /Claude login is missing/);

  const other = clone(t);
  const three = other.runWith({ input: `\n${API_KEY}\nMy Shop\n`, more: { ANTHROPIC_API_KEY: 'a-key-of-a-gateway' } });
  assert.equal(three.status, 0, three.said);
  assert.match(three.said, /does not have the form of an Anthropic API key, so setup does not use it/);
  assert.deepEqual(other.values('ANTHROPIC_API_KEY'), [API_KEY]);
  assert.ok(!three.said.includes('a-key-of-a-gateway'));
});

test('with the API key and the token both given, the API key wins: only it is written, and setup says so', (t) => {
  const { runWith, values } = clone(t);
  const { status, said } = runWith({ args: ['--yes'], more: { ANTHROPIC_API_KEY: API_KEY, CLAUDE_CODE_OAUTH_TOKEN: TOKEN } });
  assert.equal(status, 0, said);
  assert.deepEqual(values('ANTHROPIC_API_KEY'), [API_KEY]);
  assert.deepEqual(values('CLAUDE_CODE_OAUTH_TOKEN'), []);
  assert.match(said, /The API key wins/);
  assert.ok(!said.includes(API_KEY) && !said.includes(TOKEN));
});

test('non-interactive: a key of another form beside a good token stops nothing: the token is used', (t) => {
  const { runWith, values } = clone(t);
  const { status, said } = runWith({ args: ['--yes'], more: { ANTHROPIC_API_KEY: 'a-key-of-a-gateway', CLAUDE_CODE_OAUTH_TOKEN: TOKEN } });
  assert.equal(status, 0, said);
  assert.match(said, /so setup uses CLAUDE_CODE_OAUTH_TOKEN/);
  assert.deepEqual(values('CLAUDE_CODE_OAUTH_TOKEN'), [TOKEN]);
  assert.deepEqual(values('ANTHROPIC_API_KEY'), []);
  assert.ok(!said.includes('a-key-of-a-gateway') && !said.includes(TOKEN));
});

test('a login that is in .env already is kept: the answers of the environment do not replace it', (t) => {
  for (const line of [`ANTHROPIC_API_KEY=${API_KEY}`, `CLAUDE_CODE_OAUTH_TOKEN=${TOKEN}`]) {
    const c = clone(t);
    c.write('.env', `${line}\n`);
    const r = c.runWith({ args: ['--yes'], more: { ANTHROPIC_API_KEY: `${API_KEY}9`, CLAUDE_CODE_OAUTH_TOKEN: `${TOKEN}9` } });
    assert.equal(r.status, 0, r.said);
    assert.match(r.said, /Claude login: it is set already/);
    assert.deepEqual(c.values(line.split('=')[0]), [line.split('=')[1]]);
    assert.ok(!r.said.includes('Claude login is missing'));
  }
});

test('.env.claude counts as a Claude login only when it has one', (t) => {
  const run = (line) => {
    const c = clone(t);
    c.write('.env.claude', `${line}\n`);
    const r = c.runWith({ args: ['--yes'] });
    assert.equal(r.status, 0, r.said);
    return r.said;
  };
  for (const line of [
    `ANTHROPIC_API_KEY=${API_KEY}`,
    `export CLAUDE_CODE_OAUTH_TOKEN="${TOKEN}"`,
    'ANTHROPIC_AUTH_TOKEN=a-gateway',
    'CLAUDE_CODE_USE_BEDROCK=1',
    'CLAUDE_CODE_USE_VERTEX=true',
    'CLAUDE_CODE_USE_FOUNDRY=1',
  ]) {
    const said = run(line);
    assert.match(said, /Claude login: it is set already/, line);
    assert.ok(!said.includes('Claude login is missing'), line);
  }
  for (const line of ['DEFAULT_MODEL=claude-opus-5-6', 'ANTHROPIC_API_KEY=', 'CLAUDE_CODE_USE_BEDROCK=0', 'CLAUDE_CODE_USE_VERTEX=False']) {
    const said = run(line);
    assert.ok(!said.includes('Claude login: it is set already'), line);
    assert.match(said, /Claude login is missing/, line);
  }
  const locked = clone(t);
  locked.write('.env.claude', 'DEFAULT_MODEL=claude-opus-5-6\n');
  chmodSync(join(locked.dir, '.env.claude'), 0o000);
  const r = locked.runWith({ args: ['--yes'] });
  assert.equal(r.status, 1, r.said);
  assert.match(r.said, /you cannot read \.env\.claude/);
  assert.ok(!r.said.includes('Permission denied'), r.said);
});

test('ports: the defaults stay; --ask-ports and a taken port ask', async (t) => {
  const asked = clone(t);
  const one = asked.runWith({ args: ['--ask-ports'], input: '\n\nAcme Co\nabc\n3100\n5432\n' });
  assert.equal(one.status, 0, one.said);
  assert.match(one.said, /A port is a number/);
  assert.deepEqual([asked.values('MADISON_PORT'), asked.values('MADISON_POSTGRES_PORT')], [['3100'], []], 'the default is not written');

  const quiet = clone(t);
  const free = quiet.runWith({ input: '\n\nAcme Co\n', more: { MADISON_PORT: '3100', MADISON_POSTGRES_PORT: '5440' } });
  assert.equal(free.status, 0, free.said);
  assert.ok(!free.said.includes('Port for') || free.said.includes('is taken'), 'it asks nothing about a free port');

  const taken = createServer();
  await new Promise((resolve) => taken.listen(0, '127.0.0.1', resolve));
  t.after(() => taken.close());
  const { port } = taken.address();
  const busy = clone(t);
  const two = busy.runWith({ input: '\n\nAcme Co\n\n', more: { MADISON_PORT: String(port) } });
  assert.equal(two.status, 0, two.said);
  assert.ok(two.said.includes(`The port ${port} is taken`), two.said);
  assert.ok(two.said.includes(`Port for the web app [${port + 1}]`), 'it proposes the next one');
  assert.deepEqual(busy.values('MADISON_PORT'), [String(port + 1)]);
  // A second run keeps it, and asks nothing.
  const again = busy.runWith({ input: '\n', more: { MADISON_PORT: String(port) } });
  assert.ok(!again.said.includes('Port for'));
  assert.deepEqual(busy.values('MADISON_PORT'), [String(port + 1)]);

  const wrong = clone(t);
  assert.equal(wrong.runWith({ args: ['--yes'], more: { MADISON_PORT: '99999' } }).status, 1);
  wrong.noSetup('a wrong port');
});

for (const [name, id] of [
  ['Acme', 'acme'],
  ['  Zernio   Ads!!  ', 'zernio-ads'],
  ['Ünïcode', 'n-code'],
  ['!!!', 'company'],
  ['a'.repeat(50), 'a'.repeat(40)],
  [`${'x'.repeat(39)} y`, 'x'.repeat(39)],
  ['360', '360'],
  ['Null', 'null'],
  ['Tab\tName', 'tab-name'],
  ['Back\\slash "quote"', 'back-slash-quote'],
]) {
  test(`the name ${JSON.stringify(name)} makes the workspace id ${id}`, (t) => {
    const { dir, git, runWith } = clone(t);
    const { status, said } = runWith({ args: ['--yes'], more: { MADISON_COMPANY_NAME: name } });
    assert.equal(status, 0, said);
    const yaml = readFileSync(join(dir, 'company/madison.yaml'), 'utf8');
    assert.ok(yaml.includes(`\n  id: '${id}'\n`), yaml);
    const written = /\n {2}name: '(.*)'\n/.exec(yaml)[1].replaceAll("''", "'");
    assert.equal(written, name.replaceAll('\t', ' ').trim());
    assert.equal(git('status', '--porcelain'), '');
  });
}

test('a company folder of the person gets the name only when nothing of theirs changes', (t) => {
  const own = (extra) => {
    const c = clone(t);
    cpSync(join(REPO, 'examples/company'), join(c.dir, 'company'), { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', join(c.dir, 'company')], { env: c.env });
    commitIn(join(c.dir, 'company'), c.env, 'add', '-A');
    commitIn(join(c.dir, 'company'), c.env, '-c', 'user.name=Me', '-c', 'user.email=me@example.com', 'commit', '-q', '-m', 'Mine');
    // Every file looks changed to git (an old time, the same content): a `git status` that may refresh the index writes it, whatever the clock says.
    const hourAgo = new Date(Date.now() - 3_600_000);
    for (const file of c.git('ls-files').split('\n')) utimesSync(join(c.dir, 'company', file), hourAgo, hourAgo);
    extra?.(c);
    return c;
  };
  const clean = own();
  const one = clean.runWith({ input: '\n\nMy Shop\n' });
  assert.equal(one.status, 0, one.said);
  assert.equal(clean.git('log', '--format=%s'), 'Company name\nMine');
  assert.match(readFileSync(join(clean.dir, 'company/madison.yaml'), 'utf8'), /id: 'my-shop'/);
  assert.equal(
    statSync(join(clean.dir, 'company/.git/index')).mode & 0o044,
    0o044,
    'the containers read the index that the name commit wrote',
  );
  assert.equal(statSync(join(clean.dir, '.env')).mode & 0o777, 0o600, '.env stays closed');

  for (const [why, extra] of [
    ['a remote', (c) => c.git('remote', 'add', 'origin', 'https://example.com/company.git')],
    ['a change that is not committed', (c) => c.write('company/README.md', 'mine\n')],
    ['another branch', (c) => c.git('checkout', '-q', '-b', 'work')],
  ]) {
    const c = own(extra);
    const before = c.state('company');
    const index = statSync(join(c.dir, 'company/.git/index'));
    const { status, said } = c.runWith({ input: '\n\nMy Shop\n' });
    const after = statSync(join(c.dir, 'company/.git/index'));
    assert.deepEqual(
      [after.ino, after.mtimeMs, after.mode],
      [index.ino, index.mtimeMs, index.mode],
      `${why}: git did not rewrite the index`,
    );
    assert.equal(status, 0, said);
    assert.ok(!said.includes("Your company's name"), `${why}: it does not ask`);
    assert.match(said, /company's name is missing/, why);
    assert.equal(c.state('company'), before, why);
  }
});

test('--company asks for the name too, and makes no .env', (t) => {
  const { dir, git, runWith } = clone(t);
  const { status, said } = runWith({ args: ['--company'], input: 'My Shop\n' });
  assert.equal(status, 0, said);
  assert.ok(!said.includes('Claude') && !existsSync(join(dir, '.env')));
  assert.equal(git('log', '--format=%s'), 'Company name\nThe company folder at the start');
});

test('the id is a string in YAML, also for a name that YAML reads as a number or null', (t) => {
  const { dir, runWith } = clone(t);
  assert.equal(runWith({ args: ['--yes'], more: { MADISON_COMPANY_NAME: '007' } }).status, 0);
  assert.ok(readFileSync(join(dir, 'company/madison.yaml'), 'utf8').includes("\n  id: '007'\n"));
});

test('the name is not written over a madison.yaml with more than the example, or under a database of Madison', (t) => {
  const mine = clone(t);
  cpSync(join(REPO, 'examples/company'), join(mine.dir, 'company'), { recursive: true });
  writeFileSync(
    join(mine.dir, 'company/madison.yaml'),
    `${readFileSync(join(REPO, 'examples/company/madison.yaml'), 'utf8')}\nadsDashboardUrl: https://example.com\n`,
  );
  const one = mine.runWith({ args: ['--yes'], more: { MADISON_COMPANY_NAME: 'My Shop' } });
  assert.equal(one.status, 0, one.said);
  assert.match(readFileSync(join(mine.dir, 'company/madison.yaml'), 'utf8'), /id: acme\n/);
  assert.equal(mine.git('log', '--format=%s'), 'The company folder at the start');

  const started = clone(t, { docker: 'echo madison_postgres' });
  started.write('.env', 'MADISON_POSTGRES_PASSWORD=pw\n');
  const two = started.runWith({ args: ['--yes'], more: { MADISON_COMPANY_NAME: 'My Shop' } });
  assert.equal(two.status, 0, two.said);
  assert.match(readFileSync(join(started.dir, 'company/madison.yaml'), 'utf8'), /id: acme\n/);
  assert.match(two.said, /do not change workspace\.id/);
});

test('--browser asks for the Claude login (the web app has no field for it) but not for the name; a key, a token and a name that are given are still taken', (t) => {
  const { values, runWith, dir } = clone(t);
  // In a terminal, with no answer to give: the Claude question is asked, the name question is not.
  const asked = runWith({ args: ['--browser'], input: '\n\n' });
  assert.equal(asked.status, 0, asked.said);
  assert.ok(!asked.said.includes("Your company's name"), asked.said);
  assert.match(asked.said, /Company name: the web app asks for it/);
  assert.ok(!asked.said.includes('Company name: not set'), asked.said);
  // The example company stays, as the web app finds it: it asks for the name while the file is the example.
  assert.match(readFileSync(join(dir, 'company/madison.yaml'), 'utf8'), /id: acme\n  name: Acme Bikes\n/);
  assert.match(asked.said, /Paste the API key here/);
  assert.doesNotMatch(asked.said, /Claude login: the web app/);
  assert.match(asked.said, /Claude login is missing/);
  assert.deepEqual(values('CLAUDE_CODE_OAUTH_TOKEN'), []);

  const given = clone(t);
  const taken = given.runWith({ args: ['--yes', '--browser'], more: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } });
  assert.equal(taken.status, 0, taken.said);
  assert.deepEqual(given.values('CLAUDE_CODE_OAUTH_TOKEN'), [TOKEN]);
  assert.ok(!taken.said.includes(TOKEN));

  const keyed = clone(t);
  const key = keyed.runWith({ args: ['--yes', '--browser'], more: { ANTHROPIC_API_KEY: API_KEY } });
  assert.equal(key.status, 0, key.said);
  assert.deepEqual(keyed.values('ANTHROPIC_API_KEY'), [API_KEY]);
  assert.ok(!key.said.includes(API_KEY));

  const named = clone(t);
  const done = named.runWith({ args: ['--yes', '--browser'], more: { MADISON_COMPANY_NAME: 'My Shop' } });
  assert.equal(done.status, 0, done.said);
  assert.match(readFileSync(join(named.dir, 'company/madison.yaml'), 'utf8'), /id: 'my-shop'\n/);
  assert.match(done.said, /Claude login is missing/);
});

test('--browser starts Madison with no name given, and does not list the name as missing', (t) => {
  const c = clone(t, { docker: startDocker() });
  mkdirSync(join(c.root, 'tmp'));
  const { status, said } = c.runWith({
    args: ['--yes', '--browser'],
    more: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN, MADISON_PORT: '3100', TMPDIR: join(c.root, 'tmp') },
    start: true,
  });
  assert.equal(status, 0, said);
  assert.equal(upCalls(c.root).length, 1, 'Madison is started');
  assert.ok(!said.includes("company's name is missing"), said);
  assert.match(said, /Madison is running -> http:\/\/127\.0\.0\.1:3100/);
  assert.match(readFileSync(join(c.dir, 'company/madison.yaml'), 'utf8'), /id: acme\n {2}name: Acme Bikes\n/);

  // Without --browser the same run waits for the name, as before.
  const waits = clone(t, { docker: startDocker() });
  mkdirSync(join(waits.root, 'tmp'));
  const held = waits.runWith({
    args: ['--yes'],
    more: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN, MADISON_PORT: '3100', TMPDIR: join(waits.root, 'tmp') },
    start: true,
  });
  assert.equal(upCalls(waits.root).length, 0, held.said);
  assert.match(held.said, /company's name is missing/);
});

test('--web asks nothing, even in a terminal: it makes the secrets and starts Madison, and writes no Claude login and no name', (t) => {
  const c = clone(t, { docker: startDocker() });
  mkdirSync(join(c.root, 'tmp'));
  // A person at a terminal, with a key, a token and a name in it: --web takes none of them, and reads nothing from the input.
  const { status, said } = c.runWith({
    args: ['--web'],
    input: '',
    more: {
      ANTHROPIC_API_KEY: API_KEY,
      CLAUDE_CODE_OAUTH_TOKEN: TOKEN,
      MADISON_COMPANY_NAME: 'My Shop',
      MADISON_PORT: '3100',
      TMPDIR: join(c.root, 'tmp'),
    },
    start: true,
  });
  assert.equal(status, 0, said);
  assert.doesNotMatch(said, /Paste|Which one\?|\[Y\/n\]|Your company's name/);
  for (const name of SECRETS) assert.equal(c.values(name).length, 1, `${name} is made`);
  for (const name of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ZERNIO_API_KEY'])
    assert.deepEqual(c.values(name).filter(Boolean), [], `${name} is not written`);
  assert.ok(!said.includes(API_KEY) && !said.includes(TOKEN), 'no secret is shown');
  assert.match(said, /--web does not use what this terminal sets: ANTHROPIC_API_KEY CLAUDE_CODE_OAUTH_TOKEN MADISON_COMPANY_NAME/);
  assert.match(said, /Claude login: the web app asks for an Anthropic API key/);
  assert.match(said, /Company name: the web app asks for it/);
  // The example company stays: the web app asks for the name while madison.yaml is the example.
  assert.match(readFileSync(join(c.dir, 'company/madison.yaml'), 'utf8'), /id: acme\n {2}name: Acme Bikes\n/);
  assert.equal(c.git('rev-list', '--count', 'HEAD'), '1', 'no name commit');
  assert.equal(statSync(join(c.dir, '.env')).mode & 0o777, 0o600);
  schemaAccepts(c.dir);
  assert.equal(upCalls(c.root).length, 1, 'Madison is started');
  assert.ok(!said.includes('Claude login is missing'), 'the web app asks for it: it is no open point');
  assert.match(said, /Madison is running -> http:\/\/127\.0\.0\.1:3100/);
  assert.match(said, /Open it to finish the set-up there: +\|\n\| your Zernio login, your company name and an Anthropic API key\. +\|/);

  // A later run without --web does not ask for the key, and says that a key saved in the page works too.
  const later = c.runWith({ args: ['--yes'] });
  assert.equal(later.status, 0, later.said);
  assert.match(
    later.said,
    /Claude login is missing in \.env[^]*An Anthropic API key saved in Madison's page, or a login there, also works/,
  );

  // A Claude login in .env stays as it is, and --web says so.
  const kept = clone(t);
  kept.write('.env', `ANTHROPIC_API_KEY=${API_KEY}\n`);
  const again = kept.runWith({ args: ['--web'] });
  assert.equal(again.status, 0, again.said);
  assert.deepEqual(kept.values('ANTHROPIC_API_KEY'), [API_KEY]);
  assert.match(again.said, /Claude login: it is set already/);

  const both = clone(t);
  const refused = both.runWith({ args: ['--web', '--company'] });
  assert.notEqual(refused.status, 0);
  assert.match(refused.said, /use --web or --company, not both/);
  both.noSetup('--web with --company');
});

test('a second --browser run, on an install that started before, says nothing wrong about the name, and changes neither the id nor the name', (t) => {
  const example = readFileSync(join(REPO, 'examples/company/madison.yaml'), 'utf8');
  // The name is still the example's: the web app will ask.
  const asking = clone(t, { docker: 'echo madison_postgres' });
  asking.write('.env', 'MADISON_POSTGRES_PASSWORD=pw\n');
  asking.write('company/madison.yaml', example);
  const one = asking.runWith({ args: ['--yes', '--browser'], more: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } });
  assert.equal(one.status, 0, one.said);
  assert.match(one.said, /Company name: the web app asks for it/);
  assert.ok(!/it waits|the example stays|do not change workspace\.id|not used/.test(one.said), one.said);
  assert.equal(readFileSync(join(asking.dir, 'company/madison.yaml'), 'utf8'), example);

  // The web app wrote a name: the id is the example's still.
  const named = clone(t, { docker: 'echo madison_postgres' });
  named.write('.env', 'MADISON_POSTGRES_PASSWORD=pw\n');
  named.write('company/madison.yaml', example.replace('name: Acme Bikes', "name: 'My Shop'"));
  const two = named.runWith({ args: ['--yes', '--browser'], more: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } });
  assert.equal(two.status, 0, two.said);
  assert.match(two.said, /Company name: it is set already/);
  assert.ok(!/it waits|the example stays|do not change workspace\.id|not used/.test(two.said), two.said);
  assert.equal(readFileSync(join(named.dir, 'company/madison.yaml'), 'utf8'), example.replace('name: Acme Bikes', "name: 'My Shop'"));

  // No company folder yet (it is made from the example below), and Madison started before.
  const none = clone(t, { docker: 'echo madison_postgres' });
  none.write('.env', 'MADISON_POSTGRES_PASSWORD=pw\n');
  const three = none.runWith({ args: ['--yes', '--browser'], more: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } });
  assert.equal(three.status, 0, three.said);
  assert.match(three.said, /Company name: the web app asks for it/);

  // --company only writes the folder: the old warning stays, and the web app is not mentioned.
  const only = clone(t, { docker: 'echo madison_postgres' });
  only.write('.env', 'MADISON_POSTGRES_PASSWORD=pw\n');
  only.write('company/madison.yaml', example);
  const four = only.runWith({ args: ['--yes', '--browser', '--company'], more: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } });
  assert.match(four.said, /the example stays/);
  assert.ok(!/the web app asks for it/.test(four.said), four.said);

  // An empty company folder is made from the example too, so it is the same as none.
  const empty = clone(t, { docker: 'echo madison_postgres' });
  empty.write('.env', 'MADISON_POSTGRES_PASSWORD=pw\n');
  mkdirSync(join(empty.dir, 'company'));
  const five = empty.runWith({ args: ['--yes', '--browser'], more: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } });
  assert.match(five.said, /Company name: the web app asks for it/);

  // Not started, and the example file is a link: the old warning, not 'set already'.
  const linked = clone(t);
  linked.write('elsewhere.yaml', example);
  mkdirSync(join(linked.dir, 'company'));
  symlinkSync(join(linked.dir, 'elsewhere.yaml'), join(linked.dir, 'company/madison.yaml'));
  const six = linked.runWith({ args: ['--yes', '--browser'], more: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } });
  assert.ok(!/it is set already/.test(six.said), six.said);
  assert.match(six.said, /the example stays/);
});

test('files that the launcher downloaded (.madison-release with this version) start the published images, and are never built', (t) => {
  const version = /MADISON_VERSION:-(\d+\.\d+\.\d+)\}/.exec(readFileSync(join(REPO, 'compose.yaml'), 'utf8'))[1];
  const plain = clone(t);
  assert.equal(plain.runWith({ args: ['--yes'] }).status, 0);
  assert.deepEqual(plain.values('COMPOSE_FILE'), ['compose.yaml:compose.build.yaml'], 'a folder that is no release builds');

  // A runner is not the user 1000: images for that user are said to be there (MADISON_UID in the environment).
  const mine = process.platform === 'linux' && process.getuid() !== 1000 ? { MADISON_UID: String(process.getuid()) } : {};
  const downloaded = clone(t);
  downloaded.write('.madison-release', `${version}\n`);
  const { status, said } = downloaded.runWith({ args: ['--yes'], more: mine });
  assert.equal(status, 0, said);
  assert.deepEqual(downloaded.values('COMPOSE_FILE'), [], 'no build');
  assert.ok(!said.includes('not the release'), said);

  // A marker of another version is no proof.
  const old = clone(t);
  old.write('.madison-release', '0.0.1\n');
  old.write('compose.build.yaml', 'services: {}\n');
  assert.equal(old.runWith({ args: ['--yes'] }).status, 0);
  assert.deepEqual(old.values('COMPOSE_FILE'), ['compose.yaml:compose.build.yaml']);

  // A marker of another version and no build file: an update stopped halfway. It stops, and never writes a build line that cannot work.
  const half = clone(t);
  half.write('.madison-release', '0.0.1\n');
  const halted = half.runWith({ args: ['--yes'], more: mine });
  assert.equal(halted.status, 1);
  assert.match(halted.said, /two releases[^]*update/);
  assert.deepEqual(half.values('COMPOSE_FILE'), []);

  // For another user than 1000 there is nothing to build with: it stops, and says so.
  const other = clone(t);
  other.write('.madison-release', `${version}\n`);
  other.write('.env', 'MADISON_UID=1234\n');
  const stopped = other.runWith({ args: ['--yes'] });
  assert.equal(stopped.status, 1);
  assert.match(stopped.said, /no sources to build/);
  // With images for that user on the computer, MADISON_UID in the environment says so.
  const own = clone(t);
  own.write('.madison-release', `${version}\n`);
  own.write('.env', 'MADISON_UID=1234\n');
  const allowed = own.runWith({ args: ['--yes'], more: { MADISON_UID: '1234' } });
  assert.equal(allowed.status, 0, allowed.said);
  assert.deepEqual(own.values('COMPOSE_FILE'), []);
});

test('the token and the API key of the environment are in no environment of a program that setup starts', (t) => {
  const { root, runWith } = clone(t, { docker: 'echo other_postgres; env > "$(dirname "$0")/docker-env"' });
  const { status, said } = runWith({ args: ['--yes'], more: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN, ANTHROPIC_API_KEY: API_KEY } });
  assert.equal(status, 0, said);
  const seen = readFileSync(join(root, 'bin/docker-env'), 'utf8');
  assert.ok(seen.includes('PATH=') && !seen.includes('CLAUDE_CODE_OAUTH_TOKEN') && !seen.includes('ANTHROPIC_API_KEY'));
  assert.ok(!seen.includes(TOKEN) && !seen.includes(API_KEY));

  // --web leaves out the Zernio key of the terminal too: compose would give it to the containers, and the web app asks for it.
  const web = clone(t, { docker: 'echo other_postgres; env > "$(dirname "$0")/docker-env"' });
  const zernio = ['zk', 'test', 'terminal0123456789'].join('_');
  const r = web.runWith({ args: ['--web'], more: { ZERNIO_API_KEY: zernio, ZERNIO_RULES_API_KEY: zernio } });
  assert.equal(r.status, 0, r.said);
  const webSeen = readFileSync(join(web.root, 'bin/docker-env'), 'utf8');
  assert.ok(webSeen.includes('PATH=') && !webSeen.includes(zernio) && !webSeen.includes('ZERNIO_API_KEY='));
  assert.match(r.said, /--web does not use what this terminal sets: ZERNIO_API_KEY ZERNIO_RULES_API_KEY\./);
  assert.ok(!r.said.includes(zernio));
});

test('a port with a leading zero is a number, and 0 is none', (t) => {
  const { values, runWith } = clone(t);
  assert.equal(runWith({ args: ['--ask-ports'], input: '\n\nAcme\n08080\n0\n5440\n' }).status, 0);
  assert.deepEqual([values('MADISON_PORT'), values('MADISON_POSTGRES_PORT')], [['8080'], ['5440']]);
});

test('a Docker that does not answer keeps the name from being written, when .env has its password already; --company does not wait on it', (t) => {
  const { dir, runWith, write } = clone(t, { docker: 'exit 1' });
  write('.env', 'MADISON_POSTGRES_PASSWORD=pw\n');
  const { status, said } = runWith({ args: ['--yes'], more: { MADISON_COMPANY_NAME: 'My Shop' } });
  assert.equal(status, 0, said);
  assert.match(readFileSync(join(dir, 'company/madison.yaml'), 'utf8'), /id: acme\n/);
  assert.match(said, /MADISON_COMPANY_NAME: not used/);
  // --company is for a Madison without Docker: a Docker that does not answer does not count there.
  const solo = clone(t, { docker: 'exit 1' });
  assert.equal(solo.runWith({ args: ['--company', '--yes'], more: { MADISON_COMPANY_NAME: 'My Shop' } }).status, 0);
  assert.match(readFileSync(join(solo.dir, 'company/madison.yaml'), 'utf8'), /id: 'my-shop'\n/);
});

test('the output has numbered steps, a mark for each result, and a box with the command and the address; it is plain text off a terminal', (t) => {
  const { runWith } = clone(t);
  const { status, said } = runWith({
    args: ['--yes'],
    more: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN, MADISON_COMPANY_NAME: 'Acme Co', MADISON_PORT: '3100' },
  });
  assert.equal(status, 0, said);
  for (const heading of ['1/4 Claude login', '2/4 Company name', '3/4 Ports', '4/4 Writing files'])
    assert.ok(said.includes(`\n${heading}\n`), heading);
  assert.match(said, /\[ok\] Claude login: taken from CLAUDE_CODE_OAUTH_TOKEN/);
  assert.match(said, /\n {2}\[!\] {2}Back up your \.env file: it holds the key that protects your Zernio key\./);
  assert.match(said, /\nNext:\n/);
  assert.match(said, /\| Written:[^]*\.env: 6 new secrets/);
  assert.match(said, /\| Open: {3}http:\/\/127\.0\.0\.1:3100 +\|/);
  assert.ok(!said.includes('\x1b'), 'no escape codes when the output is no terminal');
  assert.ok(!said.includes(TOKEN));
  const again = runWith({ args: ['--yes'] });
  assert.match(again.said, /Written: nothing\./);
  // The Zernio key is pasted in the browser: setup never lists it.
  assert.match(again.said, /Next:\n {2}- nothing: all is set\n {2}- when you want/);
  assert.ok(!again.said.includes('Zernio API key'));
  assert.match(again.said, /\| Madison is set up\. +\|/);
});

test('a company folder without madison.yaml, or without a commit on main, is an open point', (t) => {
  const { dir, runWith, write } = clone(t);
  mkdirSync(join(dir, 'company'));
  execFileSync('git', ['init', '-q', '-b', 'main', join(dir, 'company')], { env: { ...process.env, GIT_DEFAULT_REF_FORMAT: 'files' } });
  write('company/README.md', 'mine\n');
  const { status, said } = runWith({ args: ['--yes'] });
  assert.equal(status, 0, said);
  assert.match(said, /Next:\n[^]*- \.\/company has no madison\.yaml/);
  assert.match(said, /\| Madison is set up\. Look at the list above/);
  assert.match(said, /Company name: \.\/company has no madison\.yaml/);
});

test('a company folder without madison.yaml and without a commit has both open points', (t) => {
  const { dir, runWith } = clone(t);
  mkdirSync(join(dir, 'company'));
  execFileSync('git', ['init', '-q', '-b', 'main', join(dir, 'company')], { env: { ...process.env, GIT_DEFAULT_REF_FORMAT: 'files' } });
  const { said } = runWith({ args: ['--yes'] });
  assert.match(said, /Next:\n[^]*- \.\/company has no branch main with a commit[^]*- \.\/company has no madison\.yaml/);
});

test('--company says in its box what is open: the example name that stays', (t) => {
  const { dir, git, runWith } = clone(t);
  assert.equal(runWith({ args: ['--company', '--yes'] }).status, 0);
  const again = runWith({ args: ['--company', '--yes'], more: { MADISON_COMPANY_NAME: 'Late Name' } });
  assert.equal(again.status, 0, again.said);
  assert.equal(git('log', '-1', '--format=%s'), 'Company name', 'the unchanged example gets it at the second run');
  const mine = clone(t);
  assert.equal(mine.runWith({ args: ['--company', '--yes'] }).status, 0);
  mine.git('remote', 'add', 'origin', 'https://example.com/company.git');
  const { said } = mine.runWith({ args: ['--company', '--yes'], more: { MADISON_COMPANY_NAME: 'Late Name' } });
  assert.match(unbox(said), /\| Open point: your company's name is missing[^\n]*scripts\/setup --company again/);
  assert.match(said, /MADISON_COMPANY_NAME: not used/);
  assert.ok(!said.includes('list at the end') && existsSync(join(dir, 'company')));
});

test('--company has two steps and a box', (t) => {
  const { runWith } = clone(t);
  const { status, said } = runWith({ args: ['--company', '--yes'], more: { MADISON_COMPANY_NAME: 'Acme Co' } });
  assert.equal(status, 0, said);
  assert.ok(said.includes('\n1/2 Company name\n') && said.includes('\n2/2 Company folder\n'), said);
  assert.match(
    said,
    /\| Written:[^]*madison\.yaml: workspace\.name and workspace\.id[^]*\|\n\+-+\+\n$/,
    'the box ends with its last line, no blank one',
  );
  const none = clone(t).runWith({ args: ['--company', '--yes'] });
  assert.ok(!none.said.includes('list at the end'), 'there is no list in --company');
  assert.match(none.said, /Company name: not set\. Run scripts\/setup --company again/);
});

/**
 * Runs scripts/setup of a clone on a terminal that `script` makes: on Linux and on a Mac, whose `script` has other
 * arguments. On a Mac this is its own /bin/bash 3.2, which reads the look's lines differently from a newer bash.
 */
const TERMINAL = process.platform === 'darwin' || (process.platform === 'linux' && spawnSync('script', ['--version']).status === 0);
/** A UTF-8 locale that the system has: a Mac has no C.UTF-8. */
const UTF8 = process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8';
function inTerminal(c, args, env, { cols } = {}) {
  const setup = join(c.dir, 'scripts/setup');
  // With cols: the terminal has that width, and setup has no input (`bash scripts/setup < /dev/null`, as the install of `curl | sh` runs it).
  const command = `stty cols ${cols} rows 40; '${setup}' ${args.join(' ')} < /dev/null`;
  const argv =
    process.platform === 'darwin'
      ? cols
        ? ['-q', '/dev/null', '/bin/sh', '-c', command]
        : ['-q', '/dev/null', setup, ...args]
      : ['-qec', cols ? command : [`'${setup}'`, ...args].join(' '), '/dev/null'];
  // A Mac's `script` stops on an input that is a socket, which is Node's default; /dev/null is fine for it.
  return spawnSync('script', argv, {
    env,
    encoding: 'utf8',
    cwd: c.root,
    ...(process.platform === 'darwin' && { stdio: ['ignore', 'pipe', 'pipe'] }),
  });
}

// A terminal is needed for the colours.
test('colour and bold come only on a terminal, with NO_COLOR unset and a TERM that is not dumb', { skip: !TERMINAL }, (t) => {
  const outcomes = [];
  for (const more of [{ TERM: 'xterm' }, { TERM: 'xterm', NO_COLOR: '1' }, { TERM: 'dumb' }]) {
    const c = clone(t);
    const { stdout } = inTerminal(c, ['--yes', '--no-start'], { ...c.env, ...more });
    outcomes.push(stdout.includes('\x1b[1m') && stdout.includes('\x1b[33m'));
    assert.match(stdout, /4\/4 Writing files/);
  }
  assert.deepEqual(outcomes, [true, false, false]);
});

test('CRON_SECRET: a new .env gets it, and a rerun adds it to an older .env without touching the rest', (t) => {
  const fresh = clone(t);
  assert.equal(fresh.run().status, 0);
  assert.match(fresh.values('CRON_SECRET').join(), /^[0-9a-f]{64}$/);
  assert.notEqual(fresh.values('CRON_SECRET')[0], fresh.values('BETTER_AUTH_SECRET')[0], 'each secret is its own');

  const older = clone(t);
  const before =
    SECRETS.filter((name) => name !== 'CRON_SECRET')
      .map((name) => `${name}=${'ab'.repeat(32)}\n`)
      .join('') + 'ZERNIO_API_KEY=mine\nMADISON_PORT=3100\n';
  older.write('.env', before);
  const { status, said } = older.run();
  assert.equal(status, 0, said);
  assert.match(said, /1 secret created\./);
  const after = readFileSync(join(older.dir, '.env'), 'utf8');
  assert.ok(after.startsWith(before), 'the old lines are the same');
  assert.deepEqual(
    [...after.slice(before.length).matchAll(/^([A-Z_]+)=/gm)].map(([, name]) => name).sort(),
    [
      'COMPOSE_FILE',
      'CRON_SECRET',
      'MADISON_LOGIN_COMMAND',
      ...(process.platform === 'linux' && process.getuid() !== 1000 ? ['MADISON_UID'] : []),
    ].sort(),
    'only that secret, the command of the page, and the lines that a clone of main and another user get',
  );
  assert.match(older.values('CRON_SECRET').join(), /^[0-9a-f]{64}$/);
  assert.equal(statSync(join(older.dir, '.env')).mode & 0o777, 0o600);
  assert.ok(!said.includes(older.values('CRON_SECRET')[0]), 'it is not shown');
  assert.doesNotMatch(said, /Back up your \.env file/, 'only a new MADISON_SECRET_KEY needs that');
  // A second run adds nothing.
  assert.equal(older.run().status, 0);
  assert.equal(readFileSync(join(older.dir, '.env'), 'utf8'), after);
});

test('under a database of Madison, a new company folder is made from the example and its name waits, with no false warning', (t) => {
  const { dir, runWith, write } = clone(t, { docker: 'echo madison_postgres' });
  write('.env', 'MADISON_POSTGRES_PASSWORD=pw\n');
  const { status, said } = runWith({ args: ['--yes'], more: { MADISON_COMPANY_NAME: 'My Shop' } });
  assert.equal(status, 0, said);
  assert.match(said, /Company name: it waits/);
  assert.ok(!said.includes('so there is nothing to name'), said);
  assert.match(readFileSync(join(dir, 'company/madison.yaml'), 'utf8'), /id: acme\n/);
});

test('the git history of a new company folder can be read by another user, also after the name commit', (t) => {
  const open = (path) => execFileSync('find', ['.git', '!', '-perm', '-o+r'], { cwd: path, encoding: 'utf8' }).trim();
  const closedDirs = (path) => execFileSync('find', ['.git', '-type', 'd', '!', '-perm', '-o+x'], { cwd: path, encoding: 'utf8' }).trim();
  const fresh = clone(t);
  assert.equal(fresh.runWith({ args: ['--yes'], more: { MADISON_COMPANY_NAME: 'My Shop' } }).status, 0);
  assert.equal(fresh.git('log', '--format=%s'), 'Company name\nThe company folder at the start');
  assert.equal(open(join(fresh.dir, 'company')), '', 'every file and folder of .git is open to others');
  assert.equal(closedDirs(join(fresh.dir, 'company')), '', 'and every folder can be entered');

  const plain = clone(t);
  plain.write('company/madison.yaml', 'mine: true\n');
  assert.equal(plain.run().status, 0);
  assert.equal(open(join(plain.dir, 'company')), '', 'also for a folder that had no git history');
});

/** A `docker` for a computer with an earlier Madison: it logs every call, shows the volumes (and not the ones that were removed), and can fail. */
const OLD_VOLUMES = ['madison_postgres', 'madison_data', 'madison_claude-code', 'madison_claude-agent-sdk'];
const OTHER_VOLUMES = ['other_data', 'madison_postgres_backup', 'postgres', 'my_madison_data'];
const oldMadison = (extra = '') => `
here="$(dirname "$0")"
echo "$*" >> "$here/docker.log"
case "$1 $2" in
  "volume ls") printf '%s\\n' ${[...OLD_VOLUMES, ...OTHER_VOLUMES].join(' ')} | { if [ -f "$here/removed" ]; then grep -vxF -f "$here/removed"; else cat; fi; } ;;
  "volume rm") ${extra.includes('rm-fails') ? 'exit 1' : 'echo "$3" >> "$here/removed"'} ;;
  "compose down") ${extra.includes('down-fails') ? 'exit 1' : ':'} ;;
  "ps -a") ${extra.includes('in-use') ? 'echo madison-web-1' : ':'} ;;
esac
`;
const dockerCalls = (root) =>
  existsSync(join(root, 'bin/docker.log')) ? readFileSync(join(root, 'bin/docker.log'), 'utf8').trim().split('\n') : [];
const MESSAGE = /data of an earlier Madison is here, and \.env has no database password/;

test('a second clone next to the volumes of an earlier Madison: keep or delete, and only a person deletes', (t) => {
  const composeNames = [...readFileSync(join(REPO, 'compose.yaml'), 'utf8').matchAll(/^ {4}name: (madison_\S+)$/gm)].map(
    ([, name]) => name,
  );
  assert.deepEqual(composeNames, OLD_VOLUMES, 'compose.yaml names the four volumes');
  const asked = /Keep it \(you need its \.env and its company folder\) or delete it and start fresh\? \[k\/d\]/;
  const noDelete = (c, what) => {
    assert.deepEqual(
      dockerCalls(c.root).filter((call) => /^(volume rm|compose down)/.test(call)),
      [],
      `${what}: nothing is deleted or stopped`,
    );
    c.noSetup(what);
    assert.match(c.values('COMPOSE_FILE').join(), /compose\.build\.yaml/, `${what}: the build line is there`);
  };

  // k, and Enter for the folder: it stops, with the reason and what to do.
  const keep = clone(t, { docker: oldMadison() });
  const one = keep.runWith({ input: 'k\n\n' });
  assert.equal(one.status, 1);
  assert.match(one.said, asked);
  assert.match(one.said, /The folder of that Madison, to copy them from \(or press Enter to stop\)/);
  assert.match(one.said, /Stopped: the data stays\. Run scripts\/setup --from <the folder of that Madison>/);
  noDelete(keep, 'k');
  // Anything but k and d is asked again, and three of them stop.
  const junk = clone(t, { docker: oldMadison() });
  const two = junk.runWith({ input: 'x\ndelete\n\n' });
  assert.equal(two.status, 1);
  assert.match(two.said, /Type k to keep it, or d to delete it/);
  assert.match(two.said, /no answer\. Nothing was deleted/);
  noDelete(junk, 'junk');

  // d, and not `delete`: it stops, and changes nothing.
  for (const answer of ['', 'yes', 'DELETE', 'delete it']) {
    const c = clone(t, { docker: oldMadison() });
    const { status, said } = c.runWith({ input: `d\n${answer}\n` });
    assert.equal(status, 1, answer);
    for (const name of OLD_VOLUMES) assert.ok(said.includes(`       ${name}\n`), `it lists ${name}`);
    for (const name of OTHER_VOLUMES) assert.ok(!said.includes(`       ${name}\n`), `it does not list ${name}`);
    assert.match(said, /you did not type delete\. Nothing was deleted/);
    noDelete(c, `d and "${answer}"`);
  }

  // d and delete: exactly the four volumes, after `docker compose down`, and then the setup goes on.
  const del = clone(t, { docker: oldMadison() });
  const three = del.runWith({ input: 'd\ndelete\n\n\nAcme Co\n' });
  assert.equal(three.status, 0, three.said);
  const calls = dockerCalls(del.root);
  assert.deepEqual(
    calls.filter((call) => call.startsWith('volume rm')),
    ['madison_data', 'madison_claude-code', 'madison_claude-agent-sdk', 'madison_postgres'].map((name) => `volume rm ${name}`),
    'exactly these volumes, the database last',
  );
  assert.ok(
    calls.indexOf('compose down --remove-orphans') >= 0 &&
      calls.indexOf('compose down --remove-orphans') < calls.findIndex((call) => call.startsWith('volume rm')),
    'down comes first',
  );
  assert.deepEqual(
    calls.filter((call) => !/^(volume (ls|rm)|compose (down|version)|ps -a)/.test(call)),
    [],
    'no other call',
  );
  assert.ok(
    calls.filter((call) => call.startsWith('ps -a')).every((call) => /--filter volume=madison_[a-z-]+ /.test(call)),
    'it asks about each volume',
  );
  for (const name of SECRETS) assert.match(del.values(name).join(), /^[0-9a-f]{64}$/, name);
  assert.ok(!three.said.includes('Company name: it waits'), 'the old database is gone, so the name is written');
  assert.match(readFileSync(join(del.dir, 'company/madison.yaml'), 'utf8'), /id: 'acme-co'/);
  // A second run finds no data and asks nothing.
  const again = del.runWith({ input: '' });
  assert.equal(again.status, 0, again.said);
  assert.ok(!asked.test(again.said));

  // A container that holds a volume, a `compose down` that fails, a removal that fails: it stops, with a plain line.
  for (const [extra, says] of [
    ['in-use', /the container madison-web-1 still uses madison_data\. Nothing was deleted/],
    ['down-fails', /docker compose down did not finish\. Nothing was deleted/],
    ['rm-fails', /Docker could not delete madison_data/],
  ]) {
    const c = clone(t, { docker: oldMadison(extra) });
    const { status, said } = c.runWith({ input: 'd\ndelete\n' });
    assert.equal(status, 1, extra);
    assert.match(said, says, extra);
    assert.deepEqual(
      dockerCalls(c.root).filter((call) => call.startsWith('volume rm')),
      extra === 'rm-fails' ? ['volume rm madison_data'] : [],
      extra,
    );
    c.noSetup(extra);
  }

  // --yes, a variable, or no terminal: it stops, and never deletes.
  for (const [what, args, more, input] of [
    ['--yes', ['--yes'], {}, undefined],
    ['MADISON_SETUP_NONINTERACTIVE', [], { MADISON_SETUP_NONINTERACTIVE: '1' }, 'd\ndelete\n'],
    ['no terminal', [], {}, undefined],
  ]) {
    const c = clone(t, { docker: oldMadison() });
    const { status, said } = c.runWith({ args, more, input });
    assert.equal(status, 1, what);
    assert.match(said, MESSAGE, what);
    assert.match(said, /To keep it, run scripts\/setup --from <the folder of that Madison>/, what);
    assert.match(said, /To delete it, run scripts\/setup there, in a terminal\. A script never deletes/, what);
    assert.ok(!asked.test(said), `${what}: no question`);
    noDelete(c, what);
  }
});

/** The folder of an earlier Madison next to the clone: its .env, and its company folder with a git history of its own. */
function earlierMadison(c, name = 'old madison', { env = '' } = {}) {
  const folder = join(c.root, name);
  mkdirSync(join(folder, 'company/knowledge'), { recursive: true });
  writeFileSync(
    join(folder, '.env'),
    'COMPOSE_FILE=compose.yaml:old.yaml\nMADISON_POSTGRES_PASSWORD=pw-of-the-old-install-1234\n' +
      `MADISON_SECRET_KEY=${'ab'.repeat(32)}\nMADISON_AGENT_TOKEN=old-agent-token-of-the-earlier-install\nMADISON_PORT=3100\n${env}`,
  );
  writeFileSync(join(folder, 'company/madison.yaml'), "workspace:\n  id: 'old-bikes'\n  name: 'Old Bikes'\naccounts: []\n");
  writeFileSync(join(folder, 'company/knowledge/learned.md'), 'An approved learning\n');
  const git = (...args) =>
    execFileSync('git', ['-C', join(folder, 'company'), ...args], {
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      encoding: 'utf8',
    }).trim();
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('-c', 'user.name=Old', '-c', 'user.email=old@example.com', 'commit', '-q', '-m', 'The old company');
  const state = () =>
    execFileSync('sh', ['-c', 'find . -exec ls -ldn {} + | sort -k9; find . -type f -exec cksum {} + | sort -k3'], {
      cwd: folder,
      encoding: 'utf8',
    });
  return { folder, head: git('rev-parse', 'HEAD'), state };
}

test('keep: --from copies the .env and the company folder of the earlier Madison, with its git history, and changes nothing there', (t) => {
  const c = clone(t, { docker: oldMadison() });
  const old = earlierMadison(c);
  const before = old.state();
  const { status, said } = c.runWith({ args: ['--yes', '--from', old.folder] });
  assert.equal(status, 0, said);
  assert.match(said, /Kept the data of the earlier Madison, with the \.env and the company folder of /);
  assert.deepEqual(c.values('MADISON_POSTGRES_PASSWORD'), ['pw-of-the-old-install-1234']);
  assert.deepEqual(c.values('MADISON_SECRET_KEY'), ['ab'.repeat(32)], 'the key that opens the stored Zernio key');
  assert.deepEqual(c.values('MADISON_AGENT_TOKEN'), ['old-agent-token-of-the-earlier-install']);
  assert.deepEqual(c.values('MADISON_PORT'), ['3100']);
  // This clone's own line for the images, not the one of the old folder.
  assert.deepEqual(c.values('COMPOSE_FILE'), ['compose.yaml:compose.build.yaml']);
  // A secret that the old .env does not have is added.
  assert.match(c.values('CRON_SECRET').join(), /^[0-9a-f]{64}$/);
  assert.equal(statSync(join(c.dir, '.env')).mode & 0o777, 0o600);
  assert.equal(
    readFileSync(join(c.dir, 'company/madison.yaml'), 'utf8'),
    "workspace:\n  id: 'old-bikes'\n  name: 'Old Bikes'\naccounts: []\n",
  );
  assert.equal(readFileSync(join(c.dir, 'company/knowledge/learned.md'), 'utf8'), 'An approved learning\n');
  assert.equal(c.git('rev-parse', 'HEAD'), old.head, 'the same git history');
  assert.match(said, /Company name: it is set already \(workspace\.id: old-bikes\)/);
  assert.equal(old.state(), before, 'the old folder is as it was');
  assert.deepEqual(
    dockerCalls(c.root).filter((call) => /^(volume rm|compose down)/.test(call)),
    [],
    'nothing is deleted',
  );
  schemaAccepts(c.dir);
  // A second run: the data is kept, so there is nothing to ask.
  const again = c.runWith({ args: ['--yes'] });
  assert.equal(again.status, 0, again.said);
  assert.deepEqual(c.values('MADISON_POSTGRES_PASSWORD'), ['pw-of-the-old-install-1234']);
});

test('keep after a first run that stopped: this clone keeps its own lines, and gets the old .env, .env.claude and a linked company folder', (t) => {
  const c = clone(t, { docker: oldMadison() });
  // The first run stops at the old data, and writes the build line.
  assert.equal(c.runWith({ args: ['--yes'] }).status, 1);
  assert.deepEqual(c.values('COMPOSE_FILE'), ['compose.yaml:compose.build.yaml']);
  // A line that the person wrote by hand, and one that the old .env has too: the old one wins.
  c.write('.env', `${readFileSync(join(c.dir, '.env'), 'utf8')}MY_OWN_SETTING=kept\nMADISON_PORT=3999\nMADISON_UID=77\n`);
  // Its MADISON_UID does not come along: this run chose the images for its own user.
  const old = earlierMadison(c, 'old madison', { env: 'MADISON_COMPANY_DIR=./the company\nMADISON_UID=4242\n' });
  // The old .env names its company folder by a relative path, with a space in it.
  execFileSync('mv', [join(old.folder, 'company'), join(old.folder, 'the company')]);
  writeFileSync(join(old.folder, '.env.claude'), 'CLAUDE_CODE_OAUTH_TOKEN=team-login\n');
  // Relative to where the person started setup (the tests start it in the folder above the clone).
  const { status, said } = c.runWith({ args: ['--yes', '--from', 'old madison'] });
  assert.equal(status, 0, said);
  assert.deepEqual(c.values('COMPOSE_FILE'), ['compose.yaml:compose.build.yaml'], 'the build line stays');
  assert.deepEqual(c.values('MY_OWN_SETTING'), ['kept']);
  // The last one counts: the one written by hand.
  assert.equal(c.values('MADISON_UID').at(-1), '77');
  assert.ok(!c.values('MADISON_UID').includes('4242'));
  assert.match(said, /That Madison ran as the user 4242, and this one runs as 77/);
  assert.deepEqual(c.values('MADISON_PORT'), ['3100']);
  assert.deepEqual(c.values('MADISON_COMPANY_DIR'), [], 'the copy is ./company');
  assert.equal(c.git('rev-parse', 'HEAD'), old.head);
  assert.ok(lstatSync(join(c.dir, 'company')).isDirectory());
  assert.equal(readFileSync(join(c.dir, '.env.claude'), 'utf8'), 'CLAUDE_CODE_OAUTH_TOKEN=team-login\n');
  assert.equal(statSync(join(c.dir, '.env.claude')).mode & 0o777, 0o600);
  schemaAccepts(c.dir);

  // A company folder that is a link in the old folder: the copy is the folder that it points to.
  const d = clone(t, { docker: oldMadison() });
  const linked = earlierMadison(d, 'linked madison');
  execFileSync('mv', [join(linked.folder, 'company'), join(linked.folder, 'real company')]);
  symlinkSync('real company', join(linked.folder, 'company'));
  const two = d.runWith({ args: ['--yes', '--from', linked.folder] });
  assert.equal(two.status, 0, two.said);
  assert.ok(!lstatSync(join(d.dir, 'company')).isSymbolicLink(), 'a folder, not a link');
  assert.equal(d.git('rev-parse', 'HEAD'), linked.head);
});

test('keep through an .env that is a link: the file that it points to gets the old .env', (t) => {
  const c = clone(t, { docker: oldMadison() });
  const old = earlierMadison(c);
  writeFileSync(join(c.root, 'shared.env'), 'MY_OWN_SETTING=kept\n');
  symlinkSync(join(c.root, 'shared.env'), join(c.dir, '.env'));
  const { status, said } = c.runWith({ args: ['--yes', '--from', old.folder] });
  assert.equal(status, 0, said);
  assert.ok(lstatSync(join(c.dir, '.env')).isSymbolicLink(), 'still a link');
  const written = readFileSync(join(c.root, 'shared.env'), 'utf8');
  assert.match(written, /^MADISON_POSTGRES_PASSWORD=pw-of-the-old-install-1234$/m);
  assert.match(written, /^MY_OWN_SETTING=kept$/m);
  assert.ok(!existsSync(join(c.dir, '.env.setup.copy')));
});

test('keep in a terminal: k, then the folder as a drag and drop gives it, in quotes', (t) => {
  const c = clone(t, { docker: oldMadison() });
  const old = earlierMadison(c);
  const { status, said } = c.runWith({ input: `k\n'${old.folder}'\nn\n\n` });
  assert.equal(status, 0, said);
  assert.deepEqual(c.values('MADISON_POSTGRES_PASSWORD'), ['pw-of-the-old-install-1234']);
  assert.equal(c.git('rev-parse', 'HEAD'), old.head);
  // A backslash before each space, as the Terminal of a Mac writes it.
  const d = clone(t, { docker: oldMadison() });
  const other = earlierMadison(d, 'older madison');
  const two = d.runWith({ input: `k\n${other.folder.replaceAll(' ', '\\ ')}\nn\n\n` });
  assert.equal(two.status, 0, two.said);
  assert.equal(d.git('rev-parse', 'HEAD'), other.head);
});

test('keep with a company folder that the old .env names by a full path: it stays there, and the .env keeps the line', (t) => {
  const c = clone(t, { docker: oldMadison() });
  const shared = earlierMadison(c, 'shared');
  const old = earlierMadison(c, 'old madison', { env: `MADISON_COMPANY_DIR=${join(shared.folder, 'company')}\n` });
  const { status, said } = c.runWith({ args: ['--yes', `--from=${old.folder}`] });
  assert.equal(status, 0, said);
  assert.deepEqual(c.values('MADISON_COMPANY_DIR'), [join(shared.folder, 'company')]);
  assert.ok(!existsSync(join(c.dir, 'company')), 'no copy');
});

test('keep stops, and changes nothing, when the folder is not that of an earlier Madison', (t) => {
  for (const [what, prepare, says] of [
    ['no folder', () => join(tmpdir(), 'madison-no-such-folder-4824'), /there is no folder .*Nothing was changed/],
    [
      'no .env',
      (c) => {
        const o = earlierMadison(c);
        rmSync(join(o.folder, '.env'));
        return o.folder;
      },
      /has no \.env that you can read/,
    ],
    [
      'no password',
      (c) => {
        const o = earlierMadison(c);
        writeFileSync(join(o.folder, '.env'), 'MADISON_PORT=1\n');
        return o.folder;
      },
      /has no database password/,
    ],
    [
      'no company folder',
      (c) => {
        const o = earlierMadison(c);
        rmSync(join(o.folder, 'company'), { recursive: true });
        return o.folder;
      },
      /has no madison\.yaml/,
    ],
    ['this folder', (c) => c.dir, /is this folder/],
    [
      'a company folder here',
      (c) => {
        c.write('company/notes.md', 'mine\n');
        return earlierMadison(c).folder;
      },
      /this folder has a company folder already/,
    ],
  ]) {
    const c = clone(t, { docker: oldMadison() });
    const from = prepare(c);
    const { status, said } = c.runWith({ args: ['--yes', '--from', from] });
    assert.equal(status, 1, what);
    assert.match(said, says, what);
    assert.deepEqual(c.values('MADISON_POSTGRES_PASSWORD'), [], `${what}: no password`);
    if (what !== 'a company folder here') c.noSetup(what);
    assert.ok(!existsSync(join(c.dir, '.env.setup.copy')), `${what}: nothing is left behind`);
  }
});

test('--from with no data to keep stops', (t) => {
  const c = clone(t);
  const old = earlierMadison(c);
  const { status, said } = c.runWith({ args: ['--yes', '--from', old.folder] });
  assert.equal(status, 1);
  assert.match(said, /--from keeps the data of an earlier Madison, and there is none to keep here/);
  c.noSetup('--from');
  assert.equal(c.runWith({ args: ['--company', '--from', old.folder] }).status, 1);
});

test('a rerun after a stop keeps the build line, and an .env with the old password goes on without a question', (t) => {
  const c = clone(t, { docker: oldMadison() });
  assert.equal(c.runWith({ args: ['--yes'] }).status, 1);
  const before = readFileSync(join(c.dir, '.env'), 'utf8');
  assert.equal(c.runWith({ args: ['--yes'] }).status, 1);
  assert.equal(readFileSync(join(c.dir, '.env'), 'utf8'), before, 'the second stop writes nothing');
  assert.equal(c.values('COMPOSE_FILE').length, 1);
  assert.ok(before.startsWith(readFileSync(join(c.dir, '.env.example'), 'utf8')), '.env is made from .env.example');
  // The person copies the password of the old Madison, and setup goes on with the same .env.
  c.write('.env', `${before}MADISON_POSTGRES_PASSWORD=pw-of-the-old-install-1234\n`);
  const { status, said } = c.runWith({ args: ['--yes'] });
  assert.equal(status, 0, said);
  assert.deepEqual(c.values('MADISON_POSTGRES_PASSWORD'), ['pw-of-the-old-install-1234']);
  assert.equal(c.values('COMPOSE_FILE').length, 1);
  assert.deepEqual(
    dockerCalls(c.root).filter((call) => call.startsWith('volume rm')),
    [],
  );
});

/**
 * A `docker` with the volumes of an earlier Madison, which also starts: `ps -a` with the label of the project `madison` names the
 * folder in bin/earlier-dir, as compose's label does. A `curl` that answers the web app's question about the earlier data from
 * bin/answers (one line per question; the last one repeats), and logs what it got: its arguments, and the token of its input next
 * to the one in .env at that moment.
 */
function webEarlier(c, earlierDir, answers = ['{"choice":null}']) {
  const bin = join(c.root, 'bin');
  writeFileSync(join(bin, 'earlier-dir'), earlierDir ? `${earlierDir}\n` : '');
  writeFileSync(join(bin, 'answers'), `${answers.join('\n')}\n`);
  writeFileSync(
    join(bin, 'docker'),
    `#!/bin/sh
here="$(dirname "$0")"
echo "$*" >> "$here/docker.log"
case "$1 $2" in
  "info "*) exit 0 ;;
  "volume ls") printf '%s\\n' ${[...OLD_VOLUMES, ...OTHER_VOLUMES].join(' ')} | { if [ -f "$here/removed" ]; then grep -vxF -f "$here/removed"; else cat; fi; } ;;
  "volume rm") [ ! -f "$here/rm-fails" ] || exit 1; echo "$3" >> "$here/removed" ;;
  "compose down") [ ! -f "$here/down-fails" ] || { echo 'Error: the daemon went away'; exit 1; } ;;
  "compose up") [ -z "\${MADISON_SETUP_TOKEN+x}" ] || echo 'a token of the shell' >> "$here/docker-env" ;;
  "ps -a") case "$*" in *label=com.docker.compose.project=madison*) cat "$here/earlier-dir" ;; esac ;;
esac
`,
  );
  chmodSync(join(bin, 'docker'), 0o755);
  writeFileSync(
    join(bin, 'curl'),
    `#!/bin/sh
here="$(dirname "$0")"
echo "$*" >> "$here/curl.log"
case "$*" in
  *'-X DELETE'*)
    # A second Ctrl-C while setup tells the web app: setup ignores it there, and so does this call.
    [ ! -f "$here/int-on-stop" ] || kill -INT $$
    # A closed terminal while setup tells the web app (the first call only): TERM to setup, which is the parent of this call, and to
    # this call. Setup then sends it again, from its clean-up.
    if [ -f "$here/term-on-stop" ] && [ ! -f "$here/term-sent" ]; then
      : > "$here/term-sent"
      case "$(ps -o args= -p "$PPID")" in */scripts/setup | */scripts/setup\\ *) kill -TERM "$PPID"; kill -TERM $$ ;; esac
    fi
    sed -n 's/^header = "authorization: Bearer \\(.*\\)"$/\\1/p' >> "$here/stops"
    ;;
  *'-K -'*)
    given=$(sed -n 's/^header = "authorization: Bearer \\(.*\\)"$/\\1/p')
    inenv=$(sed -n 's/^MADISON_SETUP_TOKEN=//p' .env | tail -n 1)
    echo "$given $inenv" >> "$here/tokens"
    n=$(cat "$here/asked" 2> /dev/null || echo 0); n=$((n + 1)); echo "$n" > "$here/asked"
    line=$(sed -n "\${n}p" "$here/answers"); [ -n "$line" ] || line=$(tail -n 1 "$here/answers")
    # INT: the person presses Ctrl-C; TERM: the terminal goes. Only setup gets it (the parent of the subshell that runs curl), and
    # only when that process is setup.
    # "INT fresh": the Ctrl-C comes together with the answer fresh.
    if [ "$line" = 'INT fresh' ]; then
      setup=$(ps -o ppid= -p "$PPID" | tr -d ' ')
      case "$(ps -o args= -p "$setup")" in
        */scripts/setup | */scripts/setup\\ *) kill -INT "$setup"; line='{"choice":"fresh"}' ;;
        *) echo "not setup: $setup" >> "$here/curl.log"; line='{"choice":"keep"}' ;;
      esac
    fi
    if [ "$line" = INT ] || [ "$line" = TERM ]; then
      setup=$(ps -o ppid= -p "$PPID" | tr -d ' ')
      case "$(ps -o args= -p "$setup")" in
        */scripts/setup | */scripts/setup\\ *) kill "-$line" "$setup"; line='{"choice":null}' ;;
        # Not setup: no signal, and the run ends, so that the test fails and does not wait.
        *) echo "not setup: $setup" >> "$here/curl.log"; line='{"choice":"keep"}' ;;
      esac
    fi
    printf '%s' "$line"
    ;;
esac
`,
  );
  chmodSync(join(bin, 'curl'), 0o755);
  const read = (name) => (existsSync(join(bin, name)) ? readFileSync(join(bin, name), 'utf8').trim().split('\n').filter(Boolean) : []);
  return {
    curlCalls: () => read('curl.log'),
    tokens: () => read('tokens').map((line) => line.split(' ')),
    stops: () => read('stops'),
    shellTokens: () => read('docker-env'),
  };
}

const WEB_MORE = { MADISON_PORT: '3100', MADISON_SETUP_POLL_WAIT: '0' };

test('--web keeps the data of an earlier Madison that it finds, and waits for the choice of the first page: start fresh', (t) => {
  const c = clone(t);
  const old = earlierMadison(c);
  const before = old.state();
  const fake = webEarlier(c, old.folder, ['{"choice":null}', '{"choice":null}', '{"choice":"fresh"}']);
  mkdirSync(join(c.root, 'tmp'));
  const { status, said } = c.runWith({ args: ['--web'], input: '', more: { ...WEB_MORE, TMPDIR: join(c.root, 'tmp') }, start: true });
  assert.equal(status, 0, said);
  // Kept first: its .env and its company folder came here, and nothing was asked in the terminal.
  assert.match(said, /Found the earlier Madison in [^\n]*old madison\. Its data stays/);
  assert.match(said, /Kept the data of the earlier Madison/);
  assert.doesNotMatch(said, /\[k\/d\]|Type delete/);
  assert.deepEqual(c.values('MADISON_POSTGRES_PASSWORD'), ['pw-of-the-old-install-1234']);
  assert.equal(old.state(), before, 'nothing changed in the folder of the earlier Madison');
  // It asked the web app with the token of this run, on curl's input and never in its arguments, until the choice came.
  const tokens = fake.tokens();
  assert.equal(tokens.length, 3);
  for (const [given, inEnv] of tokens) {
    assert.match(given, /^[0-9a-f]{64}$/);
    assert.equal(given, inEnv, 'the token that .env had for the web app');
  }
  for (const call of fake.curlCalls()) {
    assert.ok(!call.includes(tokens[0][0]), 'the token is in no command line');
    assert.match(call, /^-q -K - --noproxy \* -s --max-time 5 http:\/\/127\.0\.0\.1:3100\/api\/internal\/setup\/earlier-data$/);
  }
  assert.match(said, /Waiting for your choice there\. Press Ctrl-C to stop waiting: the data stays\./);
  // Fresh: it said what goes, then down, the volumes by name, and a new start.
  const calls = dockerCalls(c.root);
  const firstUp = calls.findIndex((call) => call.startsWith('compose up'));
  const down = calls.indexOf('compose down --remove-orphans');
  assert.ok(firstUp >= 0 && down > firstUp, 'the data was kept until after the start');
  assert.deepEqual(
    calls.filter((call) => call.startsWith('volume rm')),
    ['madison_data', 'madison_claude-code', 'madison_claude-agent-sdk', 'madison_postgres'].map((name) => `volume rm ${name}`),
  );
  assert.equal(calls.filter((call) => call.startsWith('compose up')).length, 2, 'started again, empty');
  assert.match(said, /You chose to start fresh, in the browser\./);
  assert.match(said, /These Docker volumes will be deleted for good/);
  assert.match(said, /Madison started fresh, with no data\./);
  // The token was for this run only.
  assert.deepEqual(c.values('MADISON_SETUP_TOKEN'), []);
  assert.ok(!said.includes(tokens[0][0]), 'the token is not shown');
  schemaAccepts(c.dir);
});

test('--web: keep in the browser deletes nothing; with no terminal setup does not wait at all', (t) => {
  const c = clone(t);
  const old = earlierMadison(c);
  const fake = webEarlier(c, old.folder, ['{"choice":"keep"}']);
  const { status, said } = c.runWith({ args: ['--web'], input: '', more: WEB_MORE, start: true });
  assert.equal(status, 0, said);
  assert.equal(fake.tokens().length, 1);
  assert.deepEqual(fake.stops(), [], 'a kept answer needs no stop');
  assert.match(said, /You kept the earlier data\./);
  assert.deepEqual(
    dockerCalls(c.root).filter((call) => /^(volume rm|compose down)/.test(call)),
    [],
  );
  assert.deepEqual(c.values('MADISON_SETUP_TOKEN'), []);

  // A script: kept, started once, and no question to the web app.
  const s = clone(t);
  const sold = earlierMadison(s);
  const sfake = webEarlier(s, sold.folder, ['{"choice":"fresh"}']);
  const run = s.runWith({ args: ['--web'], more: WEB_MORE, start: true });
  assert.equal(run.status, 0, run.said);
  assert.match(run.said, /Kept the data of the earlier Madison/);
  assert.deepEqual(sfake.curlCalls(), []);
  assert.deepEqual(s.values('MADISON_SETUP_TOKEN'), []);
  assert.deepEqual(
    dockerCalls(s.root).filter((call) => /^(volume rm|compose down)/.test(call)),
    [],
  );
  // An answer that is anything but keep or fresh is no answer: setup asks again (here, until the last line, keep).
  const o = clone(t);
  const oold = earlierMadison(o);
  const ofake = webEarlier(o, oold.folder, ['{"choice":"rm -rf /"}', 'fresh', '{"choice":"keep"}']);
  const other = o.runWith({ args: ['--web'], input: '', more: WEB_MORE, start: true });
  assert.equal(other.status, 0, other.said);
  assert.equal(ofake.tokens().length, 3);
  assert.deepEqual(
    dockerCalls(o.root).filter((call) => /^(volume rm|compose down)/.test(call)),
    [],
  );
});

test('--web: Ctrl-C while setup waits keeps the data, tells the web app with the token of this run, and removes the token', (t) => {
  const c = clone(t);
  const old = earlierMadison(c);
  const fake = webEarlier(c, old.folder, ['{"choice":null}', 'INT']);
  const { status, said } = c.runWith({ args: ['--web'], input: '', more: WEB_MORE, start: true });
  assert.equal(status, 0, said);
  assert.match(said, /Stopped waiting/);
  assert.match(said, /scripts\/setup --fresh/);
  const tokens = fake.tokens();
  assert.equal(tokens.length, 2);
  // One stop, with the same token, on curl's input.
  assert.deepEqual(fake.stops(), [tokens[0][0]]);
  const stop = fake.curlCalls().filter((call) => call.includes('-X DELETE'));
  assert.deepEqual(stop, [
    '-q -K - --noproxy * -s -o /dev/null --max-time 5 -X DELETE http://127.0.0.1:3100/api/internal/setup/earlier-data',
  ]);
  assert.deepEqual(
    dockerCalls(c.root).filter((call) => /^(volume rm|compose down)/.test(call)),
    [],
  );
  assert.deepEqual(c.values('MADISON_SETUP_TOKEN'), []);
  assert.ok(!said.includes(tokens[0][0]), 'the token is not shown');
  // A second Ctrl-C while setup tells the web app does not stop that call.
  const d = clone(t);
  const dold = earlierMadison(d);
  const dfake = webEarlier(d, dold.folder, ['{"choice":null}', 'INT']);
  writeFileSync(join(d.root, 'bin', 'int-on-stop'), '');
  const twice = d.runWith({ args: ['--web'], input: '', more: WEB_MORE, start: true });
  assert.equal(twice.status, 0, twice.said);
  assert.deepEqual(dfake.stops(), [dfake.tokens()[0][0]]);
});

test('--web: a Ctrl-C that comes together with the answer fresh wins: nothing is deleted, and the web app is told', (t) => {
  const c = clone(t);
  const old = earlierMadison(c);
  const fake = webEarlier(c, old.folder, ['{"choice":null}', 'INT fresh']);
  const { status, said } = c.runWith({ args: ['--web'], input: '', more: WEB_MORE, start: true });
  assert.equal(status, 0, said);
  assert.match(said, /Stopped waiting/);
  assert.doesNotMatch(said, /You chose to start fresh/);
  const tokens = fake.tokens();
  assert.equal(tokens.length, 2);
  assert.deepEqual(fake.stops(), [tokens[0][0]]);
  assert.deepEqual(
    dockerCalls(c.root).filter((call) => /^(volume rm|compose down)/.test(call)),
    [],
  );
  assert.deepEqual(c.values('MADISON_SETUP_TOKEN'), []);
  assert.ok(!said.includes(tokens[0][0]), 'the token is not shown');
});

test('--web: fresh was taken, and compose down fails: nothing is deleted, and the web app is told that no delete comes', (t) => {
  const c = clone(t);
  const old = earlierMadison(c);
  const fake = webEarlier(c, old.folder, ['{"choice":"fresh"}']);
  writeFileSync(join(c.root, 'bin', 'down-fails'), '');
  const { status, said } = c.runWith({ args: ['--web'], input: '', more: WEB_MORE, start: true });
  assert.equal(status, 1, said);
  assert.match(said, /docker compose down did not finish\. Nothing was deleted/);
  const tokens = fake.tokens();
  assert.equal(tokens.length, 1);
  assert.deepEqual(fake.stops(), [tokens[0][0]]);
  assert.deepEqual(
    dockerCalls(c.root).filter((call) => call.startsWith('volume rm')),
    [],
  );
  assert.deepEqual(c.values('MADISON_SETUP_TOKEN'), []);
  assert.ok(!said.includes(tokens[0][0]), 'the token is not shown');
  // After compose down the web app is down: a stop then (a volume that Docker cannot delete) tells it nothing.
  const d = clone(t);
  const dold = earlierMadison(d);
  const dfake = webEarlier(d, dold.folder, ['{"choice":"fresh"}']);
  writeFileSync(join(d.root, 'bin', 'rm-fails'), '');
  const after = d.runWith({ args: ['--web'], input: '', more: WEB_MORE, start: true });
  assert.equal(after.status, 1, after.said);
  assert.match(after.said, /Docker could not delete/);
  assert.ok(dockerCalls(d.root).includes('compose down --remove-orphans'));
  assert.deepEqual(dfake.stops(), []);
  assert.deepEqual(d.values('MADISON_SETUP_TOKEN'), []);
});

test('--web: when setup ends while it waits (TERM), it tells the web app too, removes the token, and deletes nothing', (t) => {
  const c = clone(t);
  const old = earlierMadison(c);
  const fake = webEarlier(c, old.folder, ['{"choice":null}', 'TERM']);
  const { status, said } = c.runWith({ args: ['--web'], input: '', more: WEB_MORE, start: true });
  assert.equal(status, 130, said);
  const tokens = fake.tokens();
  assert.deepEqual(fake.stops(), [tokens[0][0]]);
  assert.deepEqual(
    dockerCalls(c.root).filter((call) => /^(volume rm|compose down)/.test(call)),
    [],
  );
  assert.deepEqual(c.values('MADISON_SETUP_TOKEN'), []);
});

test('--web: a stop call that a closed terminal cuts short is sent again from the clean-up', (t) => {
  const c = clone(t);
  const old = earlierMadison(c);
  const fake = webEarlier(c, old.folder, ['{"choice":null}', 'INT']);
  writeFileSync(join(c.root, 'bin', 'term-on-stop'), '');
  const { status, said } = c.runWith({ args: ['--web'], input: '', more: WEB_MORE, start: true });
  assert.equal(status, 130, said);
  assert.ok(existsSync(join(c.root, 'bin', 'term-sent')), 'the first stop call was cut short');
  assert.deepEqual(fake.stops(), [fake.tokens()[0][0]]);
  assert.deepEqual(
    dockerCalls(c.root).filter((call) => /^(volume rm|compose down)/.test(call)),
    [],
  );
  assert.deepEqual(c.values('MADISON_SETUP_TOKEN'), []);
});

test('--web: a token in the .env of the earlier Madison, or in the shell, is not taken: setup makes its own', (t) => {
  const c = clone(t);
  const old = earlierMadison(c);
  const stale = 'b'.repeat(64);
  appendFileSync(join(old.folder, '.env'), `MADISON_SETUP_TOKEN=${stale}\n`);
  const fake = webEarlier(c, old.folder, ['{"choice":"keep"}']);
  const { status, said } = c.runWith({
    args: ['--web'],
    input: '',
    more: { ...WEB_MORE, MADISON_SETUP_TOKEN: 'c'.repeat(64) },
    start: true,
  });
  assert.equal(status, 0, said);
  const [[given, inEnv]] = fake.tokens();
  assert.match(given, /^[0-9a-f]{64}$/);
  assert.equal(given, inEnv);
  assert.deepEqual(c.values('MADISON_SETUP_TOKEN'), []);
  // The token of the shell does not reach compose, where it would win over the one of .env.
  assert.deepEqual(fake.shellTokens(), []);
  // A run that makes no token (a script: no terminal) does not keep the old one in .env either.
  const s = clone(t);
  const sold = earlierMadison(s);
  appendFileSync(join(sold.folder, '.env'), `MADISON_SETUP_TOKEN=${stale}\n`);
  webEarlier(s, sold.folder, ['{"choice":"keep"}']);
  const run = s.runWith({ args: ['--web'], more: WEB_MORE, start: true });
  assert.equal(run.status, 0, run.said);
  assert.match(run.said, /Kept the data of the earlier Madison/);
  assert.deepEqual(s.values('MADISON_SETUP_TOKEN'), []);
});

test('--web with earlier data and no folder found: a terminal asks keep or delete, a script stops; nothing goes without the typed word', (t) => {
  // No folder: the label names none, or a folder that is not a Madison's, or this one.
  for (const label of [null, '/nonexistent/madison', 'relative/path']) {
    const c = clone(t);
    webEarlier(c, label);
    const { status, said } = c.runWith({ args: ['--web'], more: WEB_MORE, start: true });
    assert.equal(status, 1, said);
    assert.match(said, /I did not find the folder of that Madison/);
    assert.match(said, /scripts\/setup --web --from <the folder of that Madison>/);
    assert.deepEqual(
      dockerCalls(c.root).filter((call) => /^(volume rm|compose down|compose up)/.test(call)),
      [],
    );
  }
  // Two earlier folders: which one is not clear, so neither.
  const two = clone(t);
  const a = earlierMadison(two, 'one');
  const b = earlierMadison(two, 'two');
  webEarlier(two, `${a.folder}\n${b.folder}`);
  assert.equal(two.runWith({ args: ['--web'], more: WEB_MORE, start: true }).status, 1);

  // A terminal: the question of setup, and a delete only after the typed word.
  const c = clone(t);
  webEarlier(c, null);
  const no = c.runWith({ args: ['--web'], input: 'd\nyes\n', more: WEB_MORE, start: true });
  assert.equal(no.status, 1);
  assert.match(no.said, /Its folder is not found, so Madison cannot open the data/);
  assert.match(no.said, /you did not type delete\. Nothing was deleted/);
  assert.deepEqual(
    dockerCalls(c.root).filter((call) => /^(volume rm|compose down)/.test(call)),
    [],
  );
  const yes = c.runWith({ args: ['--web'], input: 'd\ndelete\n', more: WEB_MORE, start: true });
  assert.equal(yes.status, 0, yes.said);
  assert.equal(dockerCalls(c.root).filter((call) => call.startsWith('volume rm')).length, 4);
});

test('--fresh deletes the volumes of Madison only after the typed word, only in a terminal, and keeps .env and the company folder', (t) => {
  const c = clone(t);
  webEarlier(c, null);
  // Not in a script.
  const script = c.runWith({ args: ['--fresh'] });
  assert.equal(script.status, 1);
  assert.match(script.said, /--fresh deletes data, so it asks you to confirm, in a terminal/);
  for (const answer of ['', 'yes', 'DELETE']) {
    const { status, said } = c.runWith({ args: ['--fresh'], input: `${answer}\n` });
    assert.equal(status, 1, answer);
    for (const name of OLD_VOLUMES) assert.ok(said.includes(`       ${name}\n`), `it lists ${name}`);
    assert.match(said, /Your \.env and your company folder stay\./);
    assert.match(said, /you did not type delete\. Nothing was deleted/);
  }
  assert.deepEqual(
    dockerCalls(c.root).filter((call) => /^(volume rm|compose down)/.test(call)),
    [],
  );
  // With an .env that has its password (a Madison of this folder): delete, then setup goes on.
  // The login with a Claude subscription was in the volumes, so setup asks for a Claude login again.
  c.write('.env', 'MADISON_POSTGRES_PASSWORD=pw-of-this-install-12345678\nMADISON_CLAUDE_LOGIN=subscription\n');
  c.write('backups/.half-way', '');
  const done = c.runWith({ args: ['--fresh'], input: 'delete\n\n\nAcme Co\n' });
  assert.equal(done.status, 0, done.said);
  assert.ok(!existsSync(join(c.dir, 'backups/.half-way')), 'no data is left that a restore left half way');
  assert.deepEqual(
    dockerCalls(c.root).filter((call) => call.startsWith('volume rm')),
    ['madison_data', 'madison_claude-code', 'madison_claude-agent-sdk', 'madison_postgres'].map((name) => `volume rm ${name}`),
  );
  assert.deepEqual(c.values('MADISON_POSTGRES_PASSWORD'), ['pw-of-this-install-12345678']);
  assert.deepEqual(c.values('MADISON_CLAUDE_LOGIN'), []);
  // Nothing left: it says so, and asks nothing.
  const again = c.runWith({ args: ['--fresh'], input: '' });
  assert.equal(again.status, 0, again.said);
  assert.match(again.said, /There is no data of Madison on this computer to delete\./);
  for (const args of [
    ['--fresh', '--company'],
    ['--fresh', '--from', c.root],
    ['--fresh', '--yes'],
  ])
    assert.equal(c.runWith({ args, input: 'delete\n' }).status, 1, args.join(' '));
});

test('--open opens the address of this Madison when it answers, and only that address', (t) => {
  const c = clone(t, { docker: startDocker() });
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  writeFileSync(join(c.root, 'bin', opener), `#!/bin/sh\necho "$*" >> "$(dirname "$0")/opened"\n`);
  chmodSync(join(c.root, 'bin', opener), 0o755);
  writeFileSync(join(c.root, 'bin', 'curl'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(c.root, 'bin', 'curl'), 0o755);
  const { status, said } = c.runWith({ args: ['--web', '--open'], more: { MADISON_PORT: '3100', DISPLAY: ':0' }, start: true });
  assert.equal(status, 0, said);
  assert.equal(readFileSync(join(c.root, 'bin/opened'), 'utf8'), 'http://127.0.0.1:3100\n');
  assert.match(said, /Opened http:\/\/127\.0\.0\.1:3100 in your browser\./);
  // No display on Linux, or no opener: the address only.
  if (process.platform === 'linux') {
    const d = clone(t, { docker: startDocker() });
    writeFileSync(join(d.root, 'bin', 'curl'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(d.root, 'bin', 'curl'), 0o755);
    const none = d.runWith({ args: ['--web', '--open'], more: { MADISON_PORT: '3100', DISPLAY: '', WAYLAND_DISPLAY: '' }, start: true });
    assert.equal(none.status, 0, none.said);
    assert.match(none.said, /Open http:\/\/127\.0\.0\.1:3100 in your browser\./);
  }
});

/** A `docker` for the start: it logs its calls, `info` can fail, and `compose up` can be slow or fail with a long log. */
const startDocker = (mode = '') => `
here="$(dirname "$0")"
echo "$*" >> "$here/docker.log"
case "$1 $2" in
  "info "*) ${mode.includes('not-running') ? 'exit 1' : 'exit 0'} ;;
  "volume ls") echo other_postgres ;;
  "compose up")
    # What Docker does with the bind mount of compose.yaml (create_host_path: false): the company folder must be there, with its
    # madison.yaml and its git history, and open for the user of the containers (another user than the person).
    folder="\${MADISON_COMPANY_DIR:-}"
    [ -n "$folder" ] || folder="$(sed -n 's/^MADISON_COMPANY_DIR=//p' .env 2> /dev/null | tail -n 1)"
    [ -n "$folder" ] || folder=./company
    [ -d "$folder" ] || { echo "invalid mount config for type \\"bind\\": bind source path does not exist: $PWD/$folder"; exit 1; }
    [ -f "$folder/madison.yaml" ] || { echo "no madison.yaml in $folder"; exit 1; }
    [ -f "$folder/.git/HEAD" ] || { echo "no git history in $folder"; exit 1; }
    for path in "$folder" "$folder/.git"; do
      case "$(ls -ld "$path" | cut -c8-10)" in r?x) ;; *) echo "$path is closed for other users"; exit 1 ;; esac
    done
    for path in "$folder/madison.yaml" "$folder/.git/HEAD"; do
      case "$(ls -ld "$path" | cut -c8-10)" in r??) ;; *) echo "$path is closed for other users"; exit 1 ;; esac
    done
    ${
      mode.includes('unseen-once')
        ? 'n=$(cat "$here/up-count" 2> /dev/null || echo 0); echo $((n + 1)) > "$here/up-count"; [ "$n" != 0 ] || { echo "Error response from daemon: invalid mount config for type \\"bind\\": bind source path does not exist: $PWD/company"; exit 1; }'
        : mode.includes('unseen-then-fail')
          ? 'n=$(cat "$here/up-count" 2> /dev/null || echo 0); echo $((n + 1)) > "$here/up-count"; [ "$n" != 0 ] || { echo "bind source path does not exist: $PWD/company"; exit 1; }; echo "port is already allocated"; exit 1'
          : mode.includes('unseen')
            ? 'echo "Error response from daemon: invalid mount config for type \\"bind\\": bind source path does not exist: $PWD/company"; exit 1'
            : mode.includes('login-taken')
              ? 'case "$*" in *"--scale claude-login=0") ;; *) echo "Error response from daemon: ports are not available: exposing port TCP 127.0.0.1:28473 -> 127.0.0.1:0: address already in use"; exit 1 ;; esac'
              : mode.includes('login-build')
                ? 'echo "target claude-login: failed to solve: process did not complete successfully: exit code: 137"; exit 1'
                : mode.includes('login-old')
                  ? 'case "$*" in *"--scale claude-login=0") ;; *) echo "volume mount subpath is not supported by this Docker"; exit 1 ;; esac'
                  : ':'
    }
    echo "start output that is not shown"; ${mode.includes('fails') ? 'i=1; while [ $i -le 60 ]; do echo "build line $i"; i=$((i+1)); done; echo "pull access denied"; exit 1' : mode.includes('slow') ? 'sleep 1.2' : ':'} ;;
esac
`;
const upCalls = (root) => dockerCalls(root).filter((call) => call.startsWith('compose up'));
const ANSWERS = { CLAUDE_CODE_OAUTH_TOKEN: TOKEN, MADISON_COMPANY_NAME: 'Acme Co', MADISON_PORT: '3100' };

test('git cleans nothing up in the background while setup makes the company folder', (t) => {
  const c = clone(t);
  const trace = join(c.root, 'git-trace');
  const { status, said } = c.runWith({ args: ['--yes'], more: { ...ANSWERS, GIT_TRACE: trace } });
  assert.equal(status, 0, said);
  const ran = readFileSync(trace, 'utf8');
  assert.match(ran, /commit -q --no-verify/);
  assert.doesNotMatch(ran, /maintenance run|gc --auto/);
});

test('Madison starts without the Claude login of the page when only that container cannot start', (t) => {
  for (const mode of ['login-taken', 'login-old']) {
    const c = clone(t, { docker: startDocker(mode) });
    const { status, said } = c.runWith({ args: ['--yes'], more: ANSWERS, start: true });
    assert.equal(status, 0, said);
    assert.deepEqual(upCalls(c.root), [
      'compose up -d --build --wait --wait-timeout 600',
      'compose up -d --build --wait --wait-timeout 600 --scale claude-login=0',
    ]);
    assert.match(
      said,
      /Madison is running\.\n[^\n]*The login with a Claude subscription does not run in the page\. Use an Anthropic API key there/,
    );
  }
});

test('an older Docker Compose stops setup before it changes anything', (t) => {
  const answers = (version) => `case "$1 $2" in "compose version") echo ${version}; exit 0 ;; esac\n${startDocker('ok')}`;
  for (const [version, said_] of [
    ['v2.24.7', '2.24'],
    ['2.25.0-desktop.1', '2.25'],
    ['1.29.2', '1.29'],
  ]) {
    const c = clone(t, { docker: answers(version) });
    const { status, said } = c.runWith({ args: ['--yes'], more: ANSWERS, start: true });
    assert.notEqual(status, 0, said);
    assert.ok(said.includes(`Docker Compose ${said_} is too old. Madison needs 2.26 or later.`), said);
    assert.ok(!existsSync(join(c.dir, '.env')) && !existsSync(join(c.dir, 'company')), 'nothing was made');
    assert.deepEqual(upCalls(c.root), []);
  }
  for (const version of ['2.26.0', 'v2.40.3-desktop.1', '5.0.1', 'dev']) {
    const c = clone(t, { docker: answers(version) });
    const { status, said } = c.runWith({ args: ['--yes'], more: ANSWERS, start: true });
    assert.equal(status, 0, said);
  }
});

test('a clone on Linux says it when Docker is so old that other machines can reach Madison, and starts', (t) => {
  const old = /Docker 24\.0\.7 is old: other machines in your network can reach Madison\. Update Docker to 28 or later\./;
  for (const [system, version, warns] of [
    ['Linux', '24.0.7 Docker Engine - Community', true],
    ['Linux', '24.0.7 Docker Desktop 4.25.0', false],
    ['Linux', '28.0.1 Docker Engine - Community', false],
    ['Linux', '4.9.3 ', false],
    ['Darwin', '24.0.7 Docker Engine - Community', false],
  ]) {
    const c = clone(t, { docker: `[ "$1" != version ] || { echo '${version}'; exit 0; }\n${startDocker('ok')}` });
    writeFileSync(join(c.root, 'bin/uname'), `#!/bin/sh\necho ${system}\n`, { mode: 0o755 });
    const { status, said } = c.runWith({ args: ['--yes'], more: ANSWERS, start: true });
    assert.equal(status, 0, said);
    assert.equal(old.test(said), warns, `${system} ${version}: ${said}`);
    assert.ok(warns || !/is old/.test(said));
  }
});

test('setup does not start Madison while a backup or restore runs, or after a restore that stopped half way', (t) => {
  const c = clone(t, { docker: startDocker() });
  const run = (args = ['--yes']) => c.runWith({ args, more: ANSWERS, start: true });
  mkdirSync(join(c.dir, 'backups/.running'), { recursive: true });
  const busy = run();
  assert.equal(busy.status, 1);
  assert.match(busy.said, /a backup or restore runs, so Madison was not started\. Wait until it ends\./);
  // Before the question of --fresh, too.
  const kept = c.runWith({ args: ['--fresh'], input: 'delete\n' });
  assert.equal(kept.status, 1);
  assert.match(kept.said, /a backup or restore runs, so nothing was deleted\./);
  // The command of the text works, also in a folder with a space in its name.
  const [, command] = /none runs: then run (rmdir .+\/backups\/\.running) and try again\./.exec(busy.said);
  execFileSync('bash', ['-c', command]);
  assert.ok(!existsSync(join(c.dir, 'backups/.running')));
  // The mark of a restore that left a container: its folder is not empty.
  mkdirSync(join(c.dir, 'backups/.running'));
  c.write('backups/.running/container', 'madison-restore-write-7\n');
  const left = run();
  assert.equal(left.status, 1);
  const [, remove] = /Run docker rm -f madison-restore-write-7, then (rm -r .+\/backups\/\.running), and try again\./.exec(left.said);
  execFileSync('bash', ['-c', remove]);
  assert.ok(!existsSync(join(c.dir, 'backups/.running')));
  c.write('backups/.half-way', '');
  const half = run();
  assert.equal(half.status, 1);
  assert.match(half.said, /a restore stopped half way, so Madison stays off: .* Run scripts\/restore in \S.* again with a good backup\./);
  assert.deepEqual(upCalls(c.root), []);
  // With no data at all (the volumes were deleted by hand), --fresh takes the mark away and Madison starts.
  const none = c.runWith({ args: ['--fresh'], input: '\n\nAcme Co\n', start: true });
  assert.equal(none.status, 0, none.said);
  assert.match(none.said, /There is no data of Madison on this computer to delete\./);
  assert.equal(upCalls(c.root).length, 1);
  // The end of a restore that worked: both are gone, and the folder of the backups stays.
  const done = run();
  assert.equal(done.status, 0, done.said);
  assert.equal(upCalls(c.root).length, 2);
});

test('a build that failed stops setup, also when the error names the Claude login of the page', (t) => {
  const c = clone(t, { docker: startDocker('login-build') });
  const { status, said } = c.runWith({ args: ['--yes'], more: ANSWERS, start: true });
  assert.notEqual(status, 0, said);
  assert.match(said, /Madison did not start/);
  assert.equal(upCalls(c.root).length, 1);
});

test('the Claude login of the page gets eight other ports when a program has one of its own', async (t) => {
  const taken = createServer();
  await new Promise((resolve) => taken.listen(28473, '127.0.0.1', resolve));
  t.after(() => taken.close());
  const c = clone(t, { docker: startDocker() });
  const ports = () => [c.values('MADISON_LOGIN_PORT_FIRST'), c.values('MADISON_LOGIN_PORT_LAST')];
  assert.equal(c.runWith({ args: ['--yes'], more: ANSWERS }).status, 0);
  assert.deepEqual(ports(), [['28480'], ['28487']]);
  schemaAccepts(c.dir);
  // A second run changes nothing: these are free.
  assert.equal(c.runWith({ args: ['--yes'], more: ANSWERS }).status, 0);
  assert.deepEqual(ports(), [['28480'], ['28487']]);
  // Madison itself has the ports: they stay.
  const own = clone(t, {
    docker: startDocker().replace(
      '"compose up")',
      '"ps -q") case "$*" in *project=madison*service=claude-login) echo its-container ;; esac ;;\n  "compose up")',
    ),
  });
  assert.equal(own.runWith({ args: ['--yes'], more: ANSWERS }).status, 0);
  assert.deepEqual([own.values('MADISON_LOGIN_PORT_FIRST'), own.values('MADISON_LOGIN_PORT_LAST')], [[], []]);
});

test('setup starts Madison, and ends with one box that says where it runs', (t) => {
  const c = clone(t, { docker: startDocker() });
  mkdirSync(join(c.root, 'tmp'));
  const { status, said } = c.runWith({ args: ['--yes'], more: { ...ANSWERS, TMPDIR: join(c.root, 'tmp') }, start: true });
  assert.equal(status, 0, said);
  assert.deepEqual(upCalls(c.root), ['compose up -d --build --wait --wait-timeout 600'], 'one start, built here, with a limit');
  assert.match(said, /\n {2}\.\.\. Building Madison\. The first time takes a few minutes\.\n/);
  assert.match(said, /\nStarting Madison\n {2}\.\.\. Building[^\n]*\n {2}\[ok\] Madison is running\.\n/);
  assert.match(said, /\| Madison is running -> http:\/\/127\.0\.0\.1:3100 +\|\n\| Press "Log in with Zernio" there\. +\|\n\+-+\+\n$/);
  assert.ok(!said.includes('Start:'), 'no command to run: setup ran it');
  assert.ok(!said.includes('start output that is not shown'), 'the output of a start that worked is not shown');
  assert.deepEqual(readdirSync(join(c.root, 'tmp')), [], 'the log of a start that worked is gone');
  for (const line of said.split('\n')) assert.ok(line.length <= 72 || !/^[|+]/.test(line), `a box line has at most 72 columns: ${line}`);
  assert.deepEqual(c.values('COMPOSE_FILE'), ['compose.yaml:compose.build.yaml']);

  // Images that are not built here (the person's own COMPOSE_FILE, as in a release): no --build, and they are downloaded.
  const own = clone(t, { docker: startDocker() });
  own.write('.env', 'COMPOSE_FILE=compose.yaml\n');
  const two = own.runWith({ args: ['--yes'], more: ANSWERS, start: true });
  assert.equal(two.status, 0, two.said);
  assert.deepEqual(upCalls(own.root), ['compose up -d --wait --wait-timeout 600']);
  assert.match(two.said, /\.\.\. Downloading Madison\./);
  assert.match(two.said, /\| Madison is running -> /);
});

test('a Docker that does not see a company folder that is there: one more try, then a message about Docker Desktop', (t) => {
  const more = { ...ANSWERS, MADISON_SETUP_RETRY_WAIT: '0' };
  // Seen at the second try (no new build): Madison runs.
  const once = clone(t, { docker: startDocker('unseen-once') });
  const ok = once.runWith({ args: ['--yes'], more, start: true });
  assert.equal(ok.status, 0, ok.said);
  assert.deepEqual(upCalls(once.root), ['compose up -d --build --wait --wait-timeout 600', 'compose up -d --wait --wait-timeout 600']);
  assert.match(ok.said, /Madison is running\./);
  // Never seen: three more tries, and a line that names the folder and what to do. The folder and .env are kept.
  const never = clone(t, { docker: startDocker('unseen') });
  const bad = never.runWith({ args: ['--yes'], more, start: true });
  assert.equal(bad.status, 1);
  assert.equal(upCalls(never.root).length, 4);
  assert.match(
    bad.said,
    /Stopped: Docker does not see the folder \.\/company, but it is there\. [^\n]*Restart Docker Desktop, then run scripts\/setup again/,
  );
  assert.ok(existsSync(join(never.dir, 'company/madison.yaml')) && existsSync(join(never.dir, '.env')));
  // The first try says it, the second fails for another reason: no more tries, and no word about Docker Desktop.
  const later = clone(t, { docker: startDocker('unseen-then-fail') });
  const worse = later.runWith({ args: ['--yes'], more, start: true });
  assert.equal(worse.status, 1);
  assert.equal(upCalls(later.root).length, 2);
  assert.match(worse.said, /Stopped: Madison did not start\./);
  assert.ok(!worse.said.includes('Docker Desktop'), worse.said);
  // Any other failure is not tried again.
  const other = clone(t, { docker: startDocker('fails') });
  other.runWith({ args: ['--yes'], more, start: true });
  assert.equal(upCalls(other.root).length, 1);
});

test('a start that fails shows the last 50 lines of its log, keeps the log, and stops', (t) => {
  const c = clone(t, { docker: startDocker('fails') });
  mkdirSync(join(c.root, 'tmp'));
  const { status, said } = c.runWith({ args: ['--yes'], more: { ...ANSWERS, TMPDIR: join(c.root, 'tmp') }, start: true });
  assert.equal(status, 1);
  assert.ok(
    said.includes('build line 12\n') && said.includes('build line 60\n') && said.includes('pull access denied\n'),
    'the last lines are shown',
  );
  assert.ok(!said.includes('build line 11\n'), 'only 50 of them');
  const [folder] = readdirSync(join(c.root, 'tmp'));
  const path = join(c.root, 'tmp', folder, 'log');
  const start = `Stopped: Madison did not start. The full log is in ${path}. When a part of Madison stopped, docker compose logs says why: run it in `;
  assert.ok(
    [c.dir, realpathSync(c.dir)].some((at) => said.includes(`${start}${at}.`)),
    said,
  );
  assert.equal(readFileSync(path, 'utf8').trim().split('\n').length, 62, 'the whole log is in the file');
  assert.equal(statSync(join(c.root, 'tmp', folder)).mode & 0o777, 0o700, 'closed to others');
  assert.ok(!said.includes('Madison is running'));
});

test('Docker that is not running, or a name that is still open, stops or waits the start', (t) => {
  const off = clone(t, { docker: startDocker('not-running') });
  const one = off.runWith({ args: ['--yes'], more: ANSWERS, start: true });
  assert.equal(one.status, 1);
  assert.match(one.said, /Stopped: Docker does not answer\. Start it/);
  // On Linux it often runs, and only the user may not use it.
  for (const [system, says] of [
    [
      'Linux',
      'Start it. If it runs, let your user use it: sudo usermod -aG docker $USER, then log out, log in, and run scripts/setup again.',
    ],
    ['Darwin', 'Start it, then run scripts/setup again.'],
  ]) {
    const c = clone(t, { docker: startDocker('not-running') });
    writeFileSync(join(c.root, 'bin/uname'), `#!/bin/sh\necho ${system}\n`, { mode: 0o755 });
    const { status, said } = c.runWith({ args: ['--yes'], more: ANSWERS, start: true });
    assert.equal(status, 1);
    assert.ok(said.includes(`Stopped: Docker does not answer. ${says}\n`), said);
  }
  assert.deepEqual(upCalls(off.root), []);

  // No name: setup does not start, because a name written after the first start would hide the rows of its database.
  const open = clone(t, { docker: startDocker() });
  const two = open.runWith({ args: ['--yes'], more: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN }, start: true });
  assert.equal(two.status, 0, two.said);
  assert.deepEqual(upCalls(open.root), []);
  assert.match(two.said, /company's name is missing[^]*\| Start: {2}docker compose up -d --build --wait/);

  // --no-start: the files, and the command.
  const none = clone(t, { docker: startDocker() });
  const three = none.runWith({ args: ['--yes'], more: ANSWERS });
  assert.equal(three.status, 0, three.said);
  assert.deepEqual(upCalls(none.root), []);
  assert.match(three.said, /\| Start: {2}docker compose up -d --build --wait/);
});

// A terminal is needed for the look. On a Mac this runs the look in its own bash 3.2.
test('on a terminal with UTF-8 the look is a title, marks, rails and a spinner; without it, ASCII', { skip: !TERMINAL }, (t) => {
  const look = (more, size) => {
    const c = clone(t, { docker: startDocker('slow') });
    const { status, stdout, stderr } = inTerminal(c, ['--yes'], { ...c.env, ...ANSWERS, ...more }, size);
    assert.equal(status, 0, stdout + stderr);
    assert.doesNotMatch(stdout + stderr, /unbound variable|command not found|syntax error/);
    return stdout;
  };
  const fancy = look({ TERM: 'xterm', LANG: UTF8, COLUMNS: '80' });
  for (const part of ['◆', '✔', '▲', '│', 'Madison is running →']) assert.ok(fancy.includes(part), part);
  const bannerOf = (text) => {
    // A Mac's `script` starts its output with a ^D (as two letters) and two backspaces: they are not part of the banner.
    const lines = text
      .replace(/[\r\x04\x08]/g, '')
      .replace(/^\^D/, '')
      .split('\n');
    const powered = lines.findIndex((line) => line.includes('Powered by zernio'));
    assert.ok(powered > 0, 'the line "Powered by zernio" shows');
    return { lines, powered, art: lines.slice(0, powered).filter((line) => line.trim() !== '') };
  };
  const bare = (line) => line.replace(/\x1b\[[0-9;]*m/g, '');
  // At 80 columns the title is the MADISON block art: 5 lines of 78 columns at most, in the colour of the terminal (no colour code), and
  // "Powered by zernio" under it, centred.
  const { lines, powered, art } = bannerOf(fancy);
  assert.equal(art.length, 5, 'the banner is 5 lines at 80 columns');
  for (const line of art) {
    assert.ok([...line].length <= 78, `a banner line is at most 78 columns: ${line}`);
    assert.ok(!line.includes('\x1b'), 'the art has no colour code: it is in the colour of the terminal');
    assert.ok(/^[\u2580-\u259f ]+$/.test(line), `the art has only block characters: ${line}`);
  }
  assert.ok(lines[powered].endsWith('\x1b[0m'), 'the Powered line ends with a colour reset');
  // Centred under the art: 30 spaces, as (78 - 17) / 2 is 30.
  assert.match(bare(lines[powered]), /^ {30}Powered by zernio$/, 'the Powered line is centred under the art');
  assert.equal(bare(lines[powered + 1]).trim(), '', 'a blank line follows the banner');
  assert.ok(!fancy.includes('Madison setup'), 'the boxed title is gone');
  // Other widths: 100 columns is the same art; 79 to 60 the medium art; 59 to 36 the small art; less than 36 the name only.
  assert.deepEqual(bannerOf(look({ TERM: 'xterm', LANG: UTF8, COLUMNS: '132' })).art, art, 'a wider terminal gets the same art');
  const medium = bannerOf(look({ TERM: 'xterm', LANG: UTF8, COLUMNS: '79' }));
  assert.equal(medium.art.length, 4, 'the medium art is 4 lines');
  assert.ok(
    medium.art.every((line) => [...line].length <= 58 && /^[\u2580-\u259f ]+$/.test(line)),
    'the medium art is 58 columns at most',
  );
  assert.match(bare(medium.lines[medium.powered]), /^ {20}Powered by zernio$/);
  assert.deepEqual(bannerOf(look({ TERM: 'xterm', LANG: UTF8, COLUMNS: '60' })).art, medium.art, '60 columns get the medium art');
  const small = bannerOf(look({ TERM: 'xterm', LANG: UTF8, COLUMNS: '59' }));
  assert.equal(small.art.length, 3, 'the small art is 3 lines');
  assert.ok(
    small.art.every((line) => [...line].length <= 34 && /^[\u2580-\u259f ]+$/.test(line)),
    'the small art is 34 columns at most',
  );
  assert.match(bare(small.lines[small.powered]), /^ {8}Powered by zernio$/);
  assert.deepEqual(bannerOf(look({ TERM: 'xterm', LANG: UTF8, COLUMNS: '36' })).art, small.art, '36 columns get the small art');
  const tiny = bannerOf(look({ TERM: 'xterm', LANG: UTF8, COLUMNS: '35' }));
  assert.deepEqual(tiny.art.map(bare), ['Madison'], 'under 36 columns it is the name only');
  // No COLUMNS: the terminal says its width, also when setup has no input (stdin is /dev/null).
  const asked = bannerOf(look({ TERM: 'xterm', LANG: UTF8 }, { cols: 60 }));
  assert.deepEqual(asked.art, medium.art, 'a terminal of 60 columns with no COLUMNS gets the medium art');
  assert.deepEqual(
    bannerOf(look({ TERM: 'xterm', LANG: UTF8 }, { cols: 100 })).art,
    art,
    'a terminal of 100 columns with no COLUMNS gets the wide art',
  );
  assert.match(fancy, /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\x1b\[0m Building Madison/, 'a spinner shows while it builds');
  assert.ok(!fancy.includes('[ok]') && !fancy.includes('+---'), 'no ASCII marks');
  assert.ok(!fancy.includes(TOKEN) && !fancy.includes('MADISON_'), 'no token, no name of a setting');
  for (const [why, more] of [
    ['no UTF-8', { TERM: 'xterm', LC_ALL: 'C', LANG: 'C' }],
    ['NO_COLOR', { TERM: 'xterm', LANG: UTF8, NO_COLOR: '1' }],
    ['a dumb terminal', { TERM: 'dumb', LANG: UTF8 }],
  ]) {
    const plain = look(more);
    assert.ok(!/[◆✔▲│╭⠋]/.test(plain), `${why}: no unicode mark`);
    assert.ok(plain.includes('[ok]') && plain.includes('Madison is running ->'), `${why}: ASCII marks`);
    if (why !== 'no UTF-8') assert.ok(!plain.includes('\x1b'), `${why}: no colour`);
  }
});

// The block art in scripts/setup is what resvg and chafa make from the brand wordmark (scripts/checks/banner-art.mjs). The test needs the two
// tools in their pinned versions (RESVG and CHAFA, or PATH): setup.yml downloads them on Linux; without them the test is skipped.
const bannerArt = (root, arg) => spawnSync(process.execPath, [join(root, 'scripts/checks/banner-art.mjs'), arg], { encoding: 'utf8' });
// When RESVG or CHAFA is set (as setup.yml does), a missing or wrong tool fails the test instead of skipping it.
const NO_BANNER_TOOLS =
  !process.env.RESVG && !process.env.CHAFA && bannerArt(REPO, '--check').status === 3 && 'resvg 0.51.0 and chafa 1.18.3 are not installed';

test('the banner art in scripts/setup is the art that resvg and chafa make of the wordmark', { skip: NO_BANNER_TOOLS }, () => {
  const run = bannerArt(REPO, '--check');
  assert.equal(run.status, 0, run.stderr);
});

test('banner-art --check fails when the art is not the art of the wordmark', { skip: NO_BANNER_TOOLS }, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'banner art '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const path of ['scripts/checks/banner-art.mjs', 'scripts/setup', 'apps/web/public/brand/madison-wordmark.svg']) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    cpSync(join(REPO, path), join(root, path));
  }
  const setup = join(root, 'scripts/setup');
  const art = readFileSync(setup, 'utf8');
  const line = art.match(/banner_art_wide\(\) \{\n[^\n]*\n[^\n]*<< 'ART'\n([^\n]+)\n/)[1];
  writeFileSync(setup, art.replace(line, line.replace('█', ' ')));
  assert.equal(bannerArt(root, '--check').status, 1, 'a changed art line is found');
  assert.equal(bannerArt(root, '--write').status, 0);
  assert.equal(readFileSync(setup, 'utf8'), art, '--write makes the art right again');
  assert.equal(bannerArt(root, '--check').status, 0);
});

test('banner-art stops on an unknown argument, and on a tool that is not there', () => {
  assert.equal(bannerArt(REPO, '--bogus').status, 2);
  const run = spawnSync(process.execPath, [join(REPO, 'scripts/checks/banner-art.mjs'), '--check'], {
    encoding: 'utf8',
    env: { ...process.env, RESVG: join(tmpdir(), 'no-such-resvg'), CHAFA: join(tmpdir(), 'no-such-chafa') },
  });
  assert.equal(run.status, 3, run.stderr);
  assert.match(run.stderr, /resvg 0\.51\.0 is not installed/);
});

// The art is the block elements only (U+2580 to U+259F), with no colour code, at most as wide as its size, and every line is used.
test('the banner art in scripts/setup is block elements only, in three sizes', () => {
  const setup = readFileSync(join(REPO, 'scripts/setup'), 'utf8');
  for (const [name, cols, rows] of [
    ['wide', 78, 5],
    ['medium', 58, 4],
    ['small', 34, 3],
  ]) {
    const block = setup.match(new RegExp(`banner_art_${name}\\(\\) \\{\\n[^\\n]*\\n[^\\n]*<< 'ART'\\n([\\s\\S]*?)\\nART\\n`));
    assert.ok(block, `scripts/setup has the ${name} art`);
    const art = block[1].split('\n');
    assert.equal(art.length, rows, `the ${name} art has ${rows} rows`);
    for (const line of art) {
      assert.ok([...line].length <= cols && /^[\u2580-\u259f ]+$/.test(line) && !line.endsWith(' '), `${name} art line: ${line}`);
    }
  }
});

// The bash 3.2 of a Mac reads "$bar─" as one name, bytes of the ─ included: a name next to a letter that is not ASCII needs braces.
test('no variable stands right before a character that is not ASCII', () => {
  const lines = readFileSync(join(REPO, 'scripts/setup'), 'utf8').split('\n');
  const bad = lines.map((line, i) => [i + 1, line]).filter(([, line]) => /\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7f]/.test(line));
  assert.deepEqual(bad, []);
});

test('the model provider and its key come from the environment, are written in .env, never shown, and a wrong one stops', (t) => {
  // In parts, so that the secret scan does not take a made-up key for a real one.
  const OPENAI_KEY = ['sk', 'proj', 'abcdefghijklmnopqrstuvwxyz0123'].join('-');
  const GEMINI_KEY = ['AI', 'za', 'Abcdefghijklmnopqrstuvwxyz012345'].join('');
  const { dir, runWith, values } = clone(t);
  const more = { MADISON_PROVIDER: 'codex', OPENAI_API_KEY: OPENAI_KEY, GEMINI_API_KEY: GEMINI_KEY, ANTHROPIC_API_KEY: API_KEY };
  const { status, said } = runWith({ args: ['--yes'], more });
  assert.equal(status, 0, said);
  assert.deepEqual(values('MADISON_PROVIDER'), ['codex']);
  assert.deepEqual(values('OPENAI_API_KEY'), [OPENAI_KEY]);
  assert.deepEqual(values('GEMINI_API_KEY'), [], 'a key of another provider stays out');
  assert.match(said, /GEMINI_API_KEY of this terminal is not used: the model provider is not gemini/);
  assert.ok(!said.includes(OPENAI_KEY) && !said.includes(GEMINI_KEY), 'no key is shown');
  assert.match(said, /Everything runs on Codex: it needs OPENAI_API_KEY or codex login, and no Claude login/);
  schemaAccepts(dir);
  // A second run keeps what .env has.
  const again = runWith({ args: ['--yes'], more: { ...more, MADISON_PROVIDER: 'claude' } });
  assert.equal(again.status, 0, again.said);
  assert.deepEqual(values('MADISON_PROVIDER'), ['codex']);
  assert.match(again.said, /Model provider: it is set already/);
  // The provider of .env wins, so the note says where to change it.
  assert.match(
    again.said,
    /GEMINI_API_KEY of this terminal is not used: \.env names the model provider codex, and \.env wins\. Set MADISON_PROVIDER=gemini in \.env/,
  );
  for (const run of [said, again.said])
    assert.ok(!run.includes('log Codex in') && !run.includes('your Claude login is missing'), 'Codex has a key: nothing to log in');

  // A provider in .env that setup does not know: the note does not show that value.
  const odd = clone(t);
  writeFileSync(join(odd.dir, '.env'), 'MADISON_PROVIDER=not-a-provider-x1\n');
  const oddRun = odd.runWith({ args: ['--yes'], more: { GEMINI_API_KEY: GEMINI_KEY, ANTHROPIC_API_KEY: API_KEY } });
  assert.match(oddRun.said, /GEMINI_API_KEY of this terminal is not used: \.env names the model provider, and \.env wins/);
  assert.ok(!oddRun.said.includes('not-a-provider-x1'), oddRun.said);

  // A Codex install with no OpenAI key and no Claude login asks for the Codex sign-in, and for no Claude login.
  const noKey = clone(t);
  const asked = noKey.runWith({ args: ['--yes'], more: { MADISON_PROVIDER: 'codex' } });
  assert.equal(asked.status, 0, asked.said);
  assert.match(asked.said, /log Codex in: set OPENAI_API_KEY in \.env, or run the ChatGPT login/);
  assert.ok(!asked.said.includes('your Claude login is missing'), asked.said);
  assert.match(asked.said, /Claude login: not needed\. Madison runs on Codex/);
  // In a terminal on Codex, setup asks for no Claude login, even when the terminal has a key; with --yes, that key is still saved.
  const inTerminal = clone(t);
  const typed = inTerminal.runWith({ input: 'My Shop\n', more: { MADISON_PROVIDER: 'codex', ANTHROPIC_API_KEY: API_KEY } });
  assert.equal(typed.status, 0, typed.said);
  assert.match(typed.said, /Claude login: not needed\. Madison runs on Codex/);
  assert.ok(!/Use it for Madison\?|Choose one/.test(typed.said), typed.said);
  assert.deepEqual(inTerminal.values('ANTHROPIC_API_KEY'), []);
  assert.deepEqual(values('ANTHROPIC_API_KEY'), [API_KEY], 'with --yes, the key of the terminal is saved on Codex too');
  // With --web, the page asks for the Codex sign-in: the list at the end does not.
  const onWeb = noKey.runWith({ args: ['--yes', '--web'] });
  assert.equal(onWeb.status, 0, onWeb.said);
  assert.ok(!onWeb.said.includes('log Codex in'), onWeb.said);
  assert.match(onWeb.said, /Claude login: not needed\. Madison runs on Codex, and the web app asks for its login/);

  // A key that many shells export for other work stays out when no provider is chosen.
  const stray = clone(t);
  const fromShell = stray.runWith({ args: ['--yes'], more: { ANTHROPIC_API_KEY: API_KEY, OPENAI_API_KEY: OPENAI_KEY } });
  assert.equal(fromShell.status, 0, fromShell.said);
  assert.deepEqual(stray.values('OPENAI_API_KEY'), []);
  assert.ok(!fromShell.said.includes(OPENAI_KEY));

  // MADISON_PROVIDER=gemini is written, with no Claude login asked for: everything runs on Gemini.
  const gemini = clone(t);
  const onGemini = gemini.runWith({ args: ['--yes'], more: { MADISON_PROVIDER: 'gemini' } });
  assert.equal(onGemini.status, 0, onGemini.said);
  assert.deepEqual(gemini.values('MADISON_PROVIDER'), ['gemini']);
  assert.match(onGemini.said, /Everything runs on Gemini: it needs GEMINI_API_KEY or a key typed in the page, and no Claude login/);
  assert.match(onGemini.said, /Claude login: not needed\. Madison runs on Gemini \(MADISON_PROVIDER=gemini\)/);
  assert.match(onGemini.said, /the Gemini API key: type it in the page/);
  assert.ok(!onGemini.said.includes('your Claude login is missing'), onGemini.said);
  schemaAccepts(gemini.dir);

  // With --yes on Gemini, the key of the terminal is written, never shown, and nothing is left to do for it.
  const geminiKey = clone(t);
  const withKey = geminiKey.runWith({
    args: ['--yes'],
    more: { MADISON_PROVIDER: 'gemini', GEMINI_API_KEY: GEMINI_KEY, OPENAI_API_KEY: OPENAI_KEY },
  });
  assert.equal(withKey.status, 0, withKey.said);
  assert.deepEqual(geminiKey.values('GEMINI_API_KEY'), [GEMINI_KEY]);
  assert.deepEqual(geminiKey.values('OPENAI_API_KEY'), [], 'a key of another provider stays out');
  assert.match(withKey.said, /Gemini API key: taken from GEMINI_API_KEY\. It is not shown/);
  assert.ok(!withKey.said.includes(GEMINI_KEY), 'no key is shown');
  assert.ok(!withKey.said.includes('the Gemini API key: type it in the page'), withKey.said);
  schemaAccepts(geminiKey.dir);

  // On Codex or Gemini a Claude login of the wrong form stops nothing: no Claude login is needed there.
  for (const [provider, login] of [
    ['codex', { ANTHROPIC_API_KEY: 'not-an-anthropic-key' }],
    ['gemini', { CLAUDE_CODE_OAUTH_TOKEN: 'not a token' }],
    ['codex', { ANTHROPIC_API_KEY: 'gw-key-of-a-gateway', CLAUDE_CODE_OAUTH_TOKEN: 'bad' }],
  ]) {
    const odd = clone(t);
    const run = odd.runWith({ args: ['--yes'], more: { MADISON_PROVIDER: provider, ...login } });
    assert.equal(run.status, 0, run.said);
    assert.match(run.said, /does not have the form of an Anthropic API key or token, so setup does not use it/);
    assert.deepEqual([odd.values('ANTHROPIC_API_KEY'), odd.values('CLAUDE_CODE_OAUTH_TOKEN')], [[], []]);
  }
  // On Claude it still stops: the key was given on purpose.
  const onClaude = clone(t);
  const stoppedOnClaude = onClaude.runWith({ args: ['--yes'], more: { ANTHROPIC_API_KEY: 'not-an-anthropic-key' } });
  assert.equal(stoppedOnClaude.status, 1, stoppedOnClaude.said);

  for (const wrong of [
    { MADISON_PROVIDER: 'mistral' },
    { MADISON_PROVIDER: 'openai' },
    { MADISON_PROVIDER: 'codex', OPENAI_API_KEY: 'not an openai key' },
    { MADISON_PROVIDER: 'gemini', GEMINI_API_KEY: 'not a gemini key' },
  ]) {
    const other = clone(t);
    const stopped = other.runWith({ args: ['--yes'], more: { ANTHROPIC_API_KEY: API_KEY, ...wrong } });
    assert.equal(stopped.status, 1, stopped.said);
    assert.match(stopped.said, /Nothing else changed/);
    other.noSetup(JSON.stringify(wrong));
  }

  // --web takes none of them: the web app has them in Settings.
  const web = clone(t);
  const fromWeb = web.runWith({ args: ['--web'], more });
  assert.equal(fromWeb.status, 0, fromWeb.said);
  for (const name of ['MADISON_PROVIDER', 'OPENAI_API_KEY', 'GEMINI_API_KEY']) assert.deepEqual(web.values(name), [], name);
  assert.match(fromWeb.said, /--web does not use what this terminal sets:.*MADISON_PROVIDER OPENAI_API_KEY GEMINI_API_KEY/);
});
