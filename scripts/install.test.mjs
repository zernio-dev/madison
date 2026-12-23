/**
 * Tests of scripts/install.sh (`curl | sh`) and scripts/release/release-assets, against a fake release that a small web server hands out on
 * this computer. No Docker and no GitHub: a `docker` that only answers the three questions of the install, a stub `scripts/setup`
 * that writes down how it was called, and a fake web app that takes the sign-in. The script runs the way `curl | sh` runs it: it is
 * the input of `sh -s`.
 *
 *   node --test scripts/install.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

const REPO = join(import.meta.dirname, '..');
const SCRIPT = readFileSync(join(REPO, 'scripts/install.sh'), 'utf8');
const VERSION = '0.9.0';
const PINNED = SCRIPT.replace('@PINNED_VERSION@', VERSION);
// In parts, so that the secret scan does not take a made-up key for a real one.
const KEY = ['zk', 'abcdefghijklmnop0123456789'].join('_');
const TOKEN = `${['sk', 'ant'].join('-')}-oat01-abcdefghijklmnopqrstuvwxyz0123456789`;
const API_KEY = `${['sk', 'ant'].join('-')}-api03-abcdefghijklmnopqrstuvwxyz0123456789`;
const OPENAI_KEY = ['sk', 'proj', 'abcdefghijklmnopqrstuvwxyz0123'].join('-');
const GEMINI_KEY = ['AI', 'za', 'Abcdefghijklmnopqrstuvwxyz012345'].join('');
const SHELLS = ['sh', ...['dash', 'bash'].filter((name) => existsOnPath(name))];

function existsOnPath(name) {
  return (process.env.PATH ?? '').split(delimiter).some((dir) => dir && existsSync(join(dir, name)));
}

// ---- A tar.gz made here, so that the tests can make the archives that no honest tool makes. ----

function tarEntry({ name, data = '', type = '0', link = '', mode = '0000644' }) {
  const body = Buffer.from(data);
  const head = Buffer.alloc(512);
  head.write(name, 0, 100);
  head.write(`${mode}\0`, 100);
  head.write('0000000\0', 108);
  head.write('0000000\0', 116);
  head.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124);
  head.write('00000000000\0', 136);
  head.write('        ', 148);
  head.write(type, 156);
  head.write(link, 157, 100);
  head.write('ustar\0', 257);
  head.write('00', 263);
  let sum = 0;
  for (const byte of head) sum += byte;
  head.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return Buffer.concat([head, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}
const tarGz = (entries) => gzipSync(Buffer.concat([...entries.map(tarEntry), Buffer.alloc(1024)]));

const COMPOSE = (version) => `services:\n  web:\n    image: ghcr.io/zernio-dev/madison-web:\${MADISON_VERSION:-${version}}\n`;
/** The stub of scripts/setup: it writes down how it was called, to the file that MADISON_TEST_LOG names. */
const SETUP = `#!/bin/sh
{
  printf 'args:'; for a in "$@"; do printf ' %s' "$a"; done; echo
  echo "cwd:$PWD"
  echo "company:\${MADISON_COMPANY_NAME:-}"
  echo "token:\${CLAUDE_CODE_OAUTH_TOKEN:-}"
  echo "api-key:\${ANTHROPIC_API_KEY:-}"
  echo "zernio-key-in-env:\${ZERNIO_API_KEY:+yes}\${ZERNIO_KEY:+yes}\${SECRET_VALUE:+yes}\${CLAUDE_TOKEN:+yes}\${ANTHROPIC_KEY:+yes}"
  echo "stdin:$(cat)"
  echo "provider:\${MADISON_PROVIDER:-}"
  echo "provider-keys:\${OPENAI_API_KEY:+openai}\${GEMINI_API_KEY:+gemini}"
} > "$MADISON_TEST_LOG"
`;

/** The entries of a release archive. `top`: its folder. */
function releaseEntries({ top = `madison-${VERSION}`, version = VERSION, extra = [], omit = [] } = {}) {
  const files = [
    { name: `${top}/compose.yaml`, data: COMPOSE(version) },
    { name: `${top}/.env.example`, data: 'X=1\n' },
    { name: `${top}/LICENSE`, data: 'license\n' },
    { name: `${top}/scripts/setup`, data: SETUP, mode: '0000755' },
    { name: `${top}/scripts/backup`, data: '#!/bin/sh\n', mode: '0000755' },
    { name: `${top}/examples/company/madison.yaml`, data: 'workspace: {}\n' },
    { name: `${top}/defaults/CLAUDE.md`, data: 'hello\n' },
  ].filter((entry) => !omit.some((path) => entry.name === `${top}/${path}`));
  return [{ name: `${top}/`, type: '5', mode: '0000755' }, ...files, ...extra];
}

const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');

/** The files of a release, and the sums for them. `sums: false` leaves the archive out of the list. */
function release(archive, { sums, wrongSum = false } = {}) {
  const line = `${wrongSum ? '0'.repeat(64) : sha(archive)}  madison-${VERSION}.tar.gz\n`;
  return { [`madison-${VERSION}.tar.gz`]: archive, SHA256SUMS: Buffer.from(sums ?? line) };
}

// ---- The fake world ----

/**
 * A fake GitHub release and a fake web app on one local server. `files`: the release files by name. `signIn`: the status that the
 * sign-in answers with.
 */
async function world(t, { files = {}, signIn = 200, message = 'That key is not valid.' } = {}) {
  const requests = [];
  const signIns = [];
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.method === 'POST' && req.url === '/api/auth/sign-in/local') {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        signIns.push({ body, type: req.headers['content-type'] });
        res.writeHead(signIn, { 'content-type': 'application/json', 'set-cookie': 'session=1' });
        res.end(signIn === 200 ? '{"ok":true}' : JSON.stringify({ message }));
      });
      return;
    }
    const name = req.url.startsWith('/release/') ? req.url.slice('/release/'.length) : null;
    if (name !== null && files[name]) {
      res.writeHead(200, { 'content-length': files[name].length });
      res.end(files[name]);
    } else if (req.url === '/') {
      res.writeHead(200);
      res.end('Madison');
    } else {
      res.writeHead(404);
      res.end('not found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { port: server.address().port, requests, signIns, base: `http://127.0.0.1:${server.address().port}` };
}

/** A person's computer: a home, a temporary folder, the programs, and a `docker` that says what the test wants. */
function computer(t, w, { docker = 'ok', compose = '2.29.1', engine = '28.0.1', uid = null, path = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'madison install '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ['home', 'tmp', 'bin']) mkdirSync(join(root, name));
  const put = (relative, text, mode = 0o644) => {
    writeFileSync(join(root, relative), text);
    chmodSync(join(root, relative), mode);
  };
  put(
    'bin/docker',
    `#!/bin/sh
if [ "$1" = info ]; then exit ${docker === 'ok' ? 0 : 1}; fi
if [ "$1" = version ]; then echo '${engine}'; exit 0; fi
if [ "$1" = compose ] && [ "$2" = version ]; then ${compose === null ? 'exit 1' : `echo ${compose}; exit 0`}; fi
if [ "$1" = compose ] && [ "$2" = ps ]; then echo '{"Service":"web","Publishers":[{"URL":"127.0.0.1","TargetPort":${w.port},"PublishedPort":${w.port},"Protocol":"tcp"},{"URL":"::","TargetPort":${w.port},"PublishedPort":${w.port},"Protocol":"tcp"}]}'; exit 0; fi
exit 1
`,
    0o755,
  );
  if (uid !== null) put('bin/id', `#!/bin/sh\necho ${uid}\n`, 0o755);
  const env = {
    PATH: path ?? `${join(root, 'bin')}${delimiter}${process.env.PATH}`,
    HOME: join(root, 'home'),
    TMPDIR: join(root, 'tmp'),
    LANG: 'C',
    MADISON_RELEASE_URL: `${w.base}/release`,
    MADISON_UID: String(process.getuid?.() ?? 1000),
    MADISON_TEST_LOG: join(root, 'setup.log'),
    NO_COLOR: '1',
  };
  const dir = join(root, 'home', 'madison');
  /** Runs the script as `curl | sh -s -- args` does: the script is the input of the shell. */
  const run = (args = [], { text = PINNED, shell = 'sh', more = {} } = {}) =>
    new Promise((resolve) => {
      const child = spawn(shell, ['-s', '--', ...args], { env: { ...env, ...more }, cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.on('data', (chunk) => (out += chunk));
      child.stderr.on('data', (chunk) => (err += chunk));
      child.on('close', (status) => resolve({ status, out, err, said: out + err }));
      child.stdin.on('error', () => {});
      child.stdin.end(text);
    });
  const secrets = () => {
    put('key.txt', `${KEY}\n`, 0o600);
    put('token.txt', `${TOKEN}\n`, 0o600);
    put('anthropic.txt', `${API_KEY}\n`, 0o600);
  };
  return {
    root,
    dir,
    env,
    run,
    put,
    secrets,
    log: () => (existsSync(env.MADISON_TEST_LOG) ? readFileSync(env.MADISON_TEST_LOG, 'utf8') : null),
    left: () => readdirSync(join(root, 'tmp')),
  };
}

const YES = (c) => [
  '--yes',
  '--company',
  'Acme Co',
  '--zernio-key-file',
  join(c.root, 'key.txt'),
  '--claude-token-file',
  join(c.root, 'token.txt'),
];
/** Nothing was changed: no folder, no call of setup, nothing left in the temporary folder. */
function untouched(c) {
  assert.ok(!existsSync(c.dir), 'the install folder was made');
  assert.equal(c.log(), null, 'setup was called');
  assert.deepEqual(c.left(), [], 'something is left in the temporary folder');
}

// ---- The install ----

for (const shell of SHELLS) {
  test(`an install with --yes, as curl | ${shell} runs it: the files, setup, the sign-in, and no secret shows`, async (t) => {
    const archive = tarGz(releaseEntries());
    const w = await world(t, { files: release(archive) });
    const c = computer(t, w);
    c.secrets();
    const r = await c.run(YES(c), { shell });
    assert.equal(r.status, 0, r.said);
    assert.match(r.out, /Getting Madison 0\.9\.0/);
    assert.match(r.out, /Owner: logged in with your Zernio key\./);
    assert.match(r.out, /Company: Acme Co/);
    assert.match(r.out, /Claude: the login is set/);
    assert.ok(r.out.trimEnd().endsWith(`Madison is at ${w.base}`), r.out);
    // The files, and only these.
    assert.equal(readFileSync(join(c.dir, '.madison-release'), 'utf8'), `${VERSION}\n`);
    for (const file of [
      'compose.yaml',
      '.env.example',
      'LICENSE',
      'scripts/setup',
      'scripts/backup',
      'examples/company/madison.yaml',
      'defaults/CLAUDE.md',
    ])
      assert.ok(existsSync(join(c.dir, file)), file);
    assert.ok(lstatSync(join(c.dir, 'scripts/setup')).mode & 0o100, 'setup runs');
    // Setup got the company and the Claude token, no Zernio key, and no input.
    const log = c.log().split('\n');
    assert.equal(log[0], 'args: --browser --yes');
    assert.match(log[1], /^cwd:.*madison$/);
    assert.deepEqual(log.slice(2), [
      'company:Acme Co',
      `token:${TOKEN}`,
      'api-key:',
      'zernio-key-in-env:',
      'stdin:',
      'provider:',
      'provider-keys:',
      '',
    ]);
    // The key went to the sign-in, in the body, and nowhere else.
    assert.deepEqual(w.signIns, [{ body: JSON.stringify({ key: KEY }), type: 'application/json' }]);
    assert.ok(!r.said.includes(KEY) && !r.said.includes(TOKEN), 'a secret was printed');
    assert.deepEqual(c.left(), [], 'the temporary folder is gone');
    assert.deepEqual(
      w.requests.filter((line) => line.startsWith('GET /release')),
      ['GET /release/SHA256SUMS', `GET /release/madison-${VERSION}.tar.gz`],
    );
  });
}

test('the key and the token can come from the environment, and a key that Madison does not take stops with its own words', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())), signIn: 401 });
  const c = computer(t, w);
  const r = await c.run(['--yes'], { more: { ZERNIO_API_KEY: KEY, CLAUDE_CODE_OAUTH_TOKEN: TOKEN } });
  assert.notEqual(r.status, 0);
  assert.match(r.err, /Madison did not take the Zernio key \(401\)\. That key is not valid\./);
  assert.ok(!r.said.includes(KEY) && !r.said.includes(TOKEN));
  assert.deepEqual(
    w.signIns.map((s) => s.body),
    [JSON.stringify({ key: KEY })],
  );
  assert.match(c.log(), new RegExp(`token:${TOKEN}\napi-key:\nzernio-key-in-env:\n`));
});

test('--provider goes to setup as MADISON_PROVIDER with --yes; it is not for the browser, and only claude, codex or gemini (ZERNIO-4989)', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  c.secrets();
  const r = await c.run([...YES(c), '--provider', 'gemini']);
  assert.equal(r.status, 0, r.said);
  assert.match(c.log(), /\nprovider:gemini\n/);
  assert.match(r.out, /Model provider: gemini\. No Claude login is needed/);
  assert.ok(!r.out.includes('Claude: the login is set'), r.out);
  const other = computer(t, w);
  other.secrets();
  for (const args of [['--provider', 'codex'], ['--web', '--provider=codex'], [...YES(other), '--provider', 'openai'], ['--provider']]) {
    const refused = await other.run(args);
    assert.equal(refused.status, 2, `${args}: ${refused.said}`);
  }
  untouched(other);
});

test('on codex or gemini, a Claude value of the terminal that is not one word is left out, not a stop; on claude it stops (ZERNIO-4989)', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  c.secrets();
  const bad = { CLAUDE_CODE_OAUTH_TOKEN: 'not a token', ANTHROPIC_API_KEY: 'short' };
  // No Claude file: the values of the environment are what counts.
  const yes = (one) => ['--yes', '--zernio-key-file', join(one.root, 'key.txt')];
  const r = await c.run([...yes(c), '--provider', 'codex'], { more: bad });
  assert.equal(r.status, 0, r.said);
  assert.match(r.out, /CLAUDE_CODE_OAUTH_TOKEN of this terminal is not one word of 8 to 400 characters, so it is left out/);
  assert.match(c.log(), /\ntoken:\napi-key:\n/);
  assert.ok(!r.out.includes('not a token'), r.out);
  const claude = computer(t, w);
  claude.secrets();
  const stopped = await claude.run([...yes(claude), '--provider', 'claude'], { more: bad });
  assert.notEqual(stopped.status, 0, stopped.said);
  assert.match(stopped.said, /must be one word of 8 to 400 characters/);
});

test('on a second run the provider of .env counts, read as setup reads it: it wins over --provider (ZERNIO-4989)', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  c.secrets();
  const yes = ['--yes', '--zernio-key-file', join(c.root, 'key.txt')];
  assert.equal((await c.run(yes)).status, 0);
  const bad = { CLAUDE_CODE_OAUTH_TOKEN: 'not a token' };
  // .env says codex (export, quotes and a comment, as setup reads them): no --provider needed, and the value is left out.
  writeFileSync(join(c.dir, '.env'), 'X=1\n  export MADISON_PROVIDER = "codex"   # chosen in setup\n');
  const codex = await c.run(yes, { more: bad });
  assert.equal(codex.status, 0, codex.said);
  assert.match(codex.out, /is left out\. The model provider does not need it/);
  assert.match(codex.out, /Model provider: codex\. No Claude login is needed/);
  // .env says claude: --provider codex does not change it, so the value stops the run, and the Claude line shows.
  writeFileSync(join(c.dir, '.env'), 'MADISON_PROVIDER=claude\n');
  const claude = await c.run([...yes, '--provider', 'codex'], { more: bad });
  assert.notEqual(claude.status, 0, claude.said);
  assert.match(claude.said, /must be one word of 8 to 400 characters/);
  const good = await c.run([...yes, '--provider', 'codex']);
  assert.equal(good.status, 0, good.said);
  assert.ok(!good.out.includes('Model provider: codex'), good.out);
});

test('the .env that counts is the one of the install folder (--dir, MADISON_DIR, a relative --dir), never a DIR of the caller (ZERNIO-4989)', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  c.secrets();
  const yes = ['--yes', '--zernio-key-file', join(c.root, 'key.txt')];
  const bad = { CLAUDE_CODE_OAUTH_TOKEN: 'not a token' };
  // A folder installed on codex, named three ways: each reads its .env, so the bad value is left out.
  const other = join(c.root, 'other');
  assert.equal((await c.run([...yes, '--dir', other])).status, 0);
  writeFileSync(join(other, '.env'), 'MADISON_PROVIDER=codex\n');
  for (const [args, more] of [
    [['--dir', other], {}],
    [[], { MADISON_DIR: other }],
    [['--dir', 'other'], {}],
  ]) {
    const r = await c.run([...yes, ...args], { more: { ...bad, ...more } });
    assert.equal(r.status, 0, `${args} ${JSON.stringify(more)}: ${r.said}`);
    assert.match(r.out, /Model provider: codex/);
  }
  // The default folder has no .env of codex: a DIR that the caller exported at the codex folder does not count.
  const stopped = await c.run(yes, { more: { ...bad, DIR: other } });
  assert.notEqual(stopped.status, 0, stopped.said);
  assert.match(stopped.said, /must be one word of 8 to 400 characters/);
});

test('the Anthropic API key comes from --claude-api-key-file or ANTHROPIC_API_KEY, goes to setup by name only, and is never printed', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  c.secrets();
  const r = await c.run(['--yes', '--zernio-key-file', join(c.root, 'key.txt'), '--claude-api-key-file', join(c.root, 'anthropic.txt')]);
  assert.equal(r.status, 0, r.said);
  assert.match(r.out, /Claude: the login is set/);

  // A key of another kind is taken too: there is no list of kinds.
  const userKey = `${['sk', 'ant'].join('-')}-usr-abcdefghijklmnopqrstuvwxyz0123456789`;
  const otherKind = computer(t, w);
  otherKind.secrets();
  otherKind.put('user.txt', `${userKey}\n`);
  const u = await otherKind.run([
    '--yes',
    '--zernio-key-file',
    join(otherKind.root, 'key.txt'),
    '--claude-api-key-file',
    join(otherKind.root, 'user.txt'),
  ]);
  assert.equal(u.status, 0, u.said);
  assert.ok(otherKind.log().includes(`api-key:${userKey}\n`));
  assert.ok(!u.said.includes(userKey));

  // A key file of another form (an Admin key, a typo) stops before setup, and names only the file.
  const wrongKey = computer(t, w);
  wrongKey.secrets();
  wrongKey.put('admin.txt', `${['sk', 'ant'].join('-')}-admin01-abcdefghijklmnopqrstuvwxyz\n`);
  const k = await wrongKey.run([
    '--yes',
    '--claude-api-key-file',
    join(wrongKey.root, 'admin.txt'),
    '--claude-token-file',
    join(wrongKey.root, 'token.txt'),
  ]);
  assert.notEqual(k.status, 0);
  assert.match(k.err, /does not hold an Anthropic API key\. It is an Admin API key, which cannot call Claude/);
  assert.ok(!k.said.includes('admin01'));
  assert.equal(wrongKey.log(), null, 'setup did not run');

  // A cut key, or one copied with a dot at its end, is refused too: setup would refuse it, and then use the token.
  for (const bad of [`${['sk', 'ant'].join('-')}-api03-abc`, `${API_KEY}.`]) {
    const cut = computer(t, w);
    cut.secrets();
    cut.put('cut.txt', `${bad}\n`);
    const x = await cut.run([
      '--yes',
      '--claude-api-key-file',
      join(cut.root, 'cut.txt'),
      '--claude-token-file',
      join(cut.root, 'token.txt'),
    ]);
    assert.notEqual(x.status, 0, bad);
    assert.match(x.err, /does not hold an Anthropic API key/);
    assert.ok(!x.said.includes(bad), 'the value is not printed');
    assert.equal(cut.log(), null, 'setup did not run');
  }
  assert.match(c.log(), new RegExp(`token:\napi-key:${API_KEY}\nzernio-key-in-env:\n`));
  assert.ok(!r.said.includes(API_KEY));

  const fromEnv = computer(t, w);
  const e = await fromEnv.run(['--yes'], { more: { ZERNIO_API_KEY: KEY, ANTHROPIC_API_KEY: API_KEY } });
  assert.equal(e.status, 0, e.said);
  assert.match(fromEnv.log(), new RegExp(`api-key:${API_KEY}\n`));
  assert.ok(!e.said.includes(API_KEY));

  // A token in a file is the choice: a key of the environment, of other work, does not go to setup.
  const tokenFile = computer(t, w);
  tokenFile.secrets();
  const f = await tokenFile.run(
    ['--yes', '--zernio-key-file', join(tokenFile.root, 'key.txt'), '--claude-token-file', join(tokenFile.root, 'token.txt')],
    {
      more: { ANTHROPIC_API_KEY: API_KEY },
    },
  );
  assert.equal(f.status, 0, f.said);
  assert.match(tokenFile.log(), new RegExp(`token:${TOKEN}\napi-key:\n`));

  const none = computer(t, w);
  const n = await none.run(['--yes'], { more: { ZERNIO_API_KEY: KEY } });
  assert.equal(n.status, 0, n.said);
  assert.match(n.out, /Claude: not set\. Give --claude-api-key-file <path> \(recommended\)/);
  assert.doesNotMatch(n.out, /browser/);
});

test('a key file with spaces or a Windows line end around the key is taken, and a page that repeats the key is not printed', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  c.put('key.txt', `  ${KEY}\r\n`);
  assert.equal((await c.run(['--yes', '--zernio-key-file', join(c.root, 'key.txt')])).status, 0);
  assert.equal(w.signIns[0].body, JSON.stringify({ key: KEY }));
  const echo = await world(t, { files: release(tarGz(releaseEntries())), signIn: 400, message: `Bad key ${KEY} here` });
  const d = computer(t, echo);
  d.put('key.txt', `${KEY}\n`);
  const r = await d.run(['--yes', '--zernio-key-file', join(d.root, 'key.txt')]);
  assert.notEqual(r.status, 0);
  assert.match(r.err, /did not take the Zernio key \(400\)/);
  assert.ok(!r.said.includes(KEY), 'the key was printed');
});

test('the sign-in goes to this computer even when a proxy is set, and does not read a curlrc', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  c.secrets();
  // A proxy that nothing listens on: a call that goes to it fails. A curlrc that asks for a trace of the body: the key would be in the file.
  writeFileSync(join(c.root, 'home/.curlrc'), `trace-ascii = "${join(c.root, 'trace.txt')}"\n`);
  // The download may use a proxy (it goes to GitHub). So the files are put there first, and the second run only starts and signs in.
  assert.equal((await c.run(['--yes'])).status, 0);
  const r = await c.run(YES(c), {
    more: { http_proxy: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', all_proxy: 'http://127.0.0.1:9', no_proxy: '' },
  });
  assert.equal(r.status, 0, r.said);
  assert.deepEqual(
    w.signIns.map((s) => s.body),
    [JSON.stringify({ key: KEY })],
  );
  if (existsSync(join(c.root, 'trace.txt')))
    assert.ok(!readFileSync(join(c.root, 'trace.txt'), 'utf8').includes(KEY), 'the key is in a trace');
});

test('a file is written whole: no .madison-tmp file is left, and the files keep their run mode', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  assert.equal((await c.run(['--yes'])).status, 0);
  const left = execFileSync('find', [c.dir, '-name', '*.madison-tmp'], { encoding: 'utf8' });
  assert.equal(left, '');
  assert.ok(lstatSync(join(c.dir, 'scripts/setup')).mode & 0o100);
  assert.ok(!(lstatSync(join(c.dir, 'compose.yaml')).mode & 0o100));
});

test('--yes with no key installs, and says that the key comes in the browser', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  const r = await c.run(['--yes']);
  assert.equal(r.status, 0, r.said);
  assert.match(r.out, /No Zernio key was given/);
  assert.deepEqual(w.signIns, []);
});

test('the web flow is the default: it needs no terminal, runs setup --web with no Claude login, no name and no input, and signs nobody in', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  for (const [flags, args] of [
    [['--no-open'], 'args: --web'],
    [['--web', '--no-open'], 'args: --web'],
    [[], 'args: --web --open'],
    [['--fresh'], 'args: --web --open --fresh'],
  ]) {
    const c = computer(t, w);
    const r = await c.run(flags, {
      more: { ZERNIO_API_KEY: KEY, ANTHROPIC_API_KEY: API_KEY, CLAUDE_CODE_OAUTH_TOKEN: TOKEN, MADISON_COMPANY_NAME: 'Acme Co' },
    });
    assert.equal(r.status, 0, r.said);
    const log = c.log().split('\n');
    assert.equal(log[0], args, flags.join(' '));
    assert.deepEqual(log.slice(2), ['company:', 'token:', 'api-key:', 'zernio-key-in-env:', 'stdin:', 'provider:', 'provider-keys:', '']);
    assert.deepEqual(w.signIns, []);
    // Setup says where Madison is, and opens the browser: this script adds nothing.
    assert.doesNotMatch(r.out, /Madison is at/);
    assert.ok(![KEY, API_KEY, TOKEN].some((secret) => r.said.includes(secret)), 'a secret was printed');
  }
});

test('--terminal is the flow with the questions of setup in the terminal: setup --browser', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  for (const flags of [
    ['--terminal', '--web'],
    ['--terminal', '--yes'],
    ['--fresh', '--yes'],
  ]) {
    const r = await c.run(flags);
    assert.equal(r.status, 2, r.said);
    assert.match(r.said, /does not go with/);
  }
  untouched(c);
  // With no terminal it stops before anything, as before: its questions need one.
  const r = await c.run(['--terminal', '--company', 'Acme Co']);
  assert.notEqual(r.status, 0);
  assert.match(r.said, /There is no terminal to ask you the questions/);
});

test('the browser flow (--web, or no flag) is not with --yes, a name or a key file', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  c.secrets();
  for (const more of [
    ['--yes'],
    ['--company', 'Acme Co'],
    ['--zernio-key-file', join(c.root, 'key.txt')],
    ['--claude-api-key-file', join(c.root, 'anthropic.txt')],
  ]) {
    const r = await c.run(['--web', ...more]);
    assert.equal(r.status, 2, r.said);
    assert.match(r.said, /use one of them|leave out --company and the key files/);
    if (more[0] === '--yes') continue;
    const plain = await c.run(more);
    assert.equal(plain.status, 2, plain.said);
    assert.match(plain.said, /leave out --company and the key files, or add --yes \(no questions\) or --terminal/);
  }
  untouched(c);
});

test('the Zernio key of the environment is not in the environment of setup or of docker', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  c.put('bin/docker', `#!/bin/sh\nenv > "${c.root}/docker-env.$$"\nexec '${join(c.root, 'bin/docker-real')}' "$@"\n`, 0o755);
  c.put(
    'bin/docker-real',
    `#!/bin/sh
if [ "$1" = compose ] && [ "$2" = ps ]; then echo '{"Publishers":[{"URL":"127.0.0.1","TargetPort":1,"PublishedPort":${w.port}}]}'; exit 0; fi
if [ "$1" = compose ] && [ "$2" = version ]; then echo 2.30.0; fi
exit 0
`,
    0o755,
  );
  // The provider keys of the terminal go to setup (it decides which one counts), and to no other program (ZERNIO-4989).
  const OPENAI = ['sk', 'proj', 'install-test-openai-key-0123456789'].join('-');
  const GEMINI = ['AI', 'za', 'InstallTestGeminiKey0123456789ab'].join('');
  const r = await c.run(['--yes'], {
    // The caller also exported the script's own names for them: they must not carry the keys on (they are cleared at the start).
    more: {
      ZERNIO_API_KEY: KEY,
      ZERNIO_RULES_API_KEY: KEY,
      OPENAI_API_KEY: OPENAI,
      GEMINI_API_KEY: GEMINI,
      OPENAI_FROM_ENV: 'x',
      GEMINI_FROM_ENV: 'x',
    },
  });
  assert.equal(r.status, 0, r.said);
  const dumps = readdirSync(c.root).filter((name) => name.startsWith('docker-env.'));
  assert.ok(dumps.length >= 2);
  for (const name of dumps)
    for (const secret of [KEY, OPENAI, GEMINI])
      assert.ok(!readFileSync(join(c.root, name), 'utf8').includes(secret), 'a key is in the environment of docker');
  assert.match(c.log(), /zernio-key-in-env:\n/);
  assert.match(c.log(), /\nprovider-keys:openaigemini\n/);
});

// ---- What must stop it ----

test('a wrong checksum stops it, and nothing changes', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries()), { wrongSum: true }) });
  const c = computer(t, w);
  const r = await c.run(['--yes']);
  assert.notEqual(r.status, 0);
  assert.match(r.err, /does not have the checksum of this release\. Nothing was changed\./);
  untouched(c);
});

test('an archive that changed after SHA256SUMS was made stops it', async (t) => {
  const files = release(tarGz(releaseEntries()));
  files[`madison-${VERSION}.tar.gz`] = tarGz(releaseEntries({ extra: [{ name: `madison-${VERSION}/NOTICE`, data: 'x' }] }));
  const w = await world(t, { files });
  const c = computer(t, w);
  const r = await c.run(['--yes']);
  assert.notEqual(r.status, 0);
  assert.match(r.err, /checksum/);
  untouched(c);
});

test('SHA256SUMS with no line for the archive, or a line that is not a checksum, stops it', async (t) => {
  const archive = tarGz(releaseEntries());
  for (const sums of [
    '',
    `${sha(archive)}  other.tar.gz\n`,
    `nothex  madison-${VERSION}.tar.gz\n`,
    `${sha(archive).slice(1)}  madison-${VERSION}.tar.gz\n`,
    `${sha(archive)}  madison-${VERSION}.tar.gz\n${sha(archive)}  madison-${VERSION}.tar.gz\n`,
  ]) {
    const w = await world(t, { files: release(archive, { sums }) });
    const c = computer(t, w);
    const r = await c.run(['--yes']);
    assert.notEqual(r.status, 0, JSON.stringify(sums));
    assert.match(r.err, /SHA256SUMS has no checksum|checksum/);
    untouched(c);
  }
});

test('a release that does not exist stops it with one clear line', async (t) => {
  const w = await world(t, { files: {} });
  const c = computer(t, w);
  const r = await c.run(['--yes']);
  assert.notEqual(r.status, 0);
  assert.match(r.err, /could not download .*SHA256SUMS/);
  untouched(c);
});

const BAD_ARCHIVES = {
  'a path with ..': {
    entries: () => releaseEntries({ extra: [{ name: `madison-${VERSION}/../escape`, data: 'x' }] }),
    says: /unsafe|does not take/,
  },
  'an absolute path': {
    entries: () => releaseEntries({ extra: [{ name: '/etc/madison-escape', data: 'x' }] }),
    says: /unsafe|does not take/,
  },
  'a link in place of a file': {
    entries: () => [
      ...releaseEntries({ omit: ['scripts/backup'] }),
      { name: `madison-${VERSION}/scripts/backup`, type: '2', link: '/etc/passwd' },
    ],
    says: /link or a special file/,
  },
  'a hard link': {
    entries: () => [
      ...releaseEntries({ omit: ['scripts/backup'] }),
      { name: `madison-${VERSION}/scripts/backup`, type: '1', link: `madison-${VERSION}/compose.yaml` },
    ],
    says: /link or a special file/,
  },
  'a file that an install does not take': {
    entries: () => releaseEntries({ extra: [{ name: `madison-${VERSION}/web/app.js`, data: 'x' }] }),
    says: /does not take: web\/app\.js/,
  },
  'a second top folder': {
    entries: () => releaseEntries({ extra: [{ name: 'other/compose.yaml', data: 'x' }] }),
    says: /more than one top folder/,
  },
  'a file at the top': {
    entries: () => [{ name: 'compose.yaml', data: COMPOSE(VERSION) }],
    says: /unsafe|not a Madison release|top folder/,
  },
  'a name with a space': {
    entries: () => releaseEntries({ extra: [{ name: `madison-${VERSION}/defaults/a b`, data: 'x' }] }),
    says: /does not take/,
  },
  'no setup': { entries: () => releaseEntries({ omit: ['scripts/setup'] }), says: /not a Madison release/ },
  'no company example': { entries: () => releaseEntries({ omit: ['examples/company/madison.yaml'] }), says: /not a Madison release/ },
  'the files of another version': { entries: () => releaseEntries({ version: '0.8.0' }), says: /not Madison 0\.9\.0/ },
};
for (const [what, { entries, says }] of Object.entries(BAD_ARCHIVES)) {
  test(`an archive with ${what} stops it, and nothing changes`, async (t) => {
    const w = await world(t, { files: release(tarGz(entries())) });
    const c = computer(t, w);
    const r = await c.run(['--yes']);
    assert.notEqual(r.status, 0, r.said);
    assert.match(r.err, says);
    assert.equal(c.log(), null);
    assert.ok(!existsSync(join(c.root, 'escape')) && !existsSync('/etc/madison-escape'));
    assert.deepEqual(c.left(), []);
    // Not even the marker: the folder is not there.
    assert.ok(!existsSync(c.dir), 'the install folder was made');
  });
}

test('a copy that is not from a release stops it', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  const r = await c.run(['--yes'], { text: SCRIPT });
  assert.notEqual(r.status, 0);
  assert.match(r.err, /not from a release/);
  assert.deepEqual(w.requests, []);
  untouched(c);
});

test('a script that was cut runs nothing, wherever it is cut', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  c.secrets();
  const lines = PINNED.split('\n');
  const cuts = new Set([lines.length - 2, lines.length - 3, lines.length - 4, Math.floor(lines.length / 2), 10, 100]);
  const texts = [...cuts].map((n) => lines.slice(0, n).join('\n'));
  // Cut in the middle of the last line, and just before its last word.
  const last = PINNED.lastIndexOf('main "$@"');
  for (const n of [last, last + 4, last + 9, last + 10, last + 20, PINNED.length - 8, PINNED.length - 2]) texts.push(PINNED.slice(0, n));
  for (const text of texts) {
    const r = await c.run(YES(c), { text });
    assert.deepEqual(w.requests, [], `a cut script made a request: ${JSON.stringify(text.slice(-40))}`);
    assert.ok(!existsSync(c.dir) && c.log() === null, `a cut script did something: ${JSON.stringify(text.slice(-40))}`);
    if (text.length > PINNED.length - 40) assert.notEqual(r.status, 0);
  }
  // The whole script, with its last line, runs.
  assert.equal((await c.run(YES(c))).status, 0);
});

test('a secret in the command line is refused, and nothing happens', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  for (const args of [
    ['--zernio-key', 'abc'],
    ['--zernio-key=abc'],
    ['--claude-token', 'abc'],
    ['--claude-api-key', 'abc'],
    ['--anthropic-api-key=abc'],
    ['--claude-api-key-file', API_KEY],
    ['--token', TOKEN],
    [KEY],
    [TOKEN],
    ['--zernio-key-file', KEY],
    [`--claude-token-file=${TOKEN}`],
    ['--company', KEY],
    ['--openai-api-key', 'abc'],
    ['--gemini-api-key=abc'],
    [OPENAI_KEY],
    [`--openai-api-key=${OPENAI_KEY}`],
    [GEMINI_KEY],
    [['AQ', 'made-up'].join('.')],
    [`--gemini-api-key-file=${['AQ', 'made-up'].join('.')}`],
  ]) {
    const r = await c.run(['--yes', ...args]);
    assert.equal(r.status, 2, `${args}: ${r.said}`);
    assert.match(r.err, /Do not give a secret in the command line/);
    assert.ok(!r.said.includes(TOKEN.slice(10)) && !r.said.includes(KEY.slice(5)), 'the secret is printed back');
    assert.ok(!r.said.includes(OPENAI_KEY.slice(8)) && !r.said.includes(GEMINI_KEY.slice(4)), 'the key is printed back');
  }
  assert.deepEqual(w.requests, []);
  untouched(c);
});

test('words that it does not know, and a flag with no value, are refused', async (t) => {
  const w = await world(t);
  const c = computer(t, w);
  for (const args of [['--bogus'], ['install'], ['--dir'], ['--company', '--yes'], ['--company='], ['--zernio-key-file', 'key.txt']]) {
    const r = await c.run(args);
    assert.equal(r.status, 2, `${args}: ${r.said}`);
  }
  assert.deepEqual(w.requests, []);
});

test('--help prints the options and does nothing else', async (t) => {
  const w = await world(t);
  const c = computer(t, w);
  const r = await c.run(['--help'], { text: SCRIPT });
  assert.equal(r.status, 0);
  assert.match(r.out, /--zernio-key-file <path>/);
  assert.deepEqual(w.requests, []);
});

test('a key file that is not one key stops it before any download', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  for (const text of ['two words\n', '', 'short\n', `${KEY}\n${KEY}\n`, 'has"quote-and-more-than-8\n', 'in side-a-line\n']) {
    c.put('key.txt', text);
    const r = await c.run(['--yes', '--zernio-key-file', join(c.root, 'key.txt')]);
    assert.notEqual(r.status, 0);
    assert.match(r.err, /must be one word/);
    assert.ok(!r.said.includes('two words'));
  }
  const r = await c.run(['--yes', '--zernio-key-file', join(c.root, 'nothing.txt')]);
  assert.match(r.err, /cannot be read/);
  assert.deepEqual(w.requests, []);
  untouched(c);
});

// ---- The checks of the computer, before anything is downloaded ----

test('root is told to use a normal user, before any download', { skip: process.platform !== 'linux' }, async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w, { uid: 0 });
  const r = await c.run([], { more: { MADISON_UID: '' } });
  assert.equal(r.status, 1);
  assert.match(
    r.err,
    /as the normal user with the id 1000, not as root.*id -nu 1000.*install it now, as root \(Docker: https.*usermod -aG docker/,
  );
  assert.doesNotMatch(r.err, /clone/);
  // On a new server Docker does not work yet, and root may have set its own id: the user still comes first.
  const server = computer(t, w, { uid: 0, docker: 'down' });
  const first = await server.run([], { more: { MADISON_UID: '0' } });
  assert.match(first.err, /not as root/);
  assert.doesNotMatch(first.err, /does not answer/);
  assert.deepEqual(w.requests, []);
  untouched(c);
});

test('an old Docker on Linux gets one warning and the install goes on', { skip: process.platform !== 'linux' }, async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  for (const [engine, times] of [
    ['27.5.1 Docker Engine - Community', 1],
    ['27.5.1 Docker Desktop 4.37.0 (178610)', 0],
    // Podman.
    ['5.4.0 linux/amd64/ubuntu-24.04', 0],
    ['28.0.0', 0],
    ['<no value>', 0],
  ]) {
    const c = computer(t, w, { engine });
    c.secrets();
    const r = await c.run(YES(c));
    assert.equal(r.status, 0, r.said);
    assert.equal(r.err.split('is old: other machines in your network can reach Madison').length - 1, times, engine);
  }
});

test('Docker that is old, does not answer, or has no Compose stops it before any download', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  for (const [options, says] of [
    [{ compose: '2.25.0' }, /Compose 2\.25 is too old/],
    [{ compose: 'v1.29.2' }, /Compose 1\.29 is too old/],
    [{ compose: null }, /Docker Compose is missing/],
    [{ compose: 'banana' }, /Docker Compose is missing/],
    [{ docker: 'down' }, /Docker is installed, but it does not answer\. Start Docker/],
  ]) {
    const c = computer(t, w, options);
    const r = await c.run(['--yes']);
    assert.notEqual(r.status, 0);
    assert.match(r.err, says);
    untouched(c);
  }
  assert.deepEqual(w.requests, []);
  // The versions that are enough.
  for (const compose of ['2.26.0', '2.26.0-desktop.1', 'v2.40.3', '3.0.0']) {
    const c = computer(t, w, { compose });
    assert.equal((await c.run(['--yes'])).status, 0, compose);
  }
});

test('no Docker, no git, no bash, no curl, no tar: one line each, and no download', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const tools = [
    'sh',
    'bash',
    'git',
    'curl',
    'tar',
    'awk',
    'sed',
    'grep',
    'cut',
    'tr',
    'head',
    'sort',
    'wc',
    'find',
    'cp',
    'mkdir',
    'dirname',
    'ls',
    'cat',
    'mktemp',
    'uname',
    'id',
    'sleep',
    'chmod',
    'rm',
    'sha256sum',
    'shasum',
    'env',
    'printf',
  ];
  const only = (c, leave) => {
    const bin = join(c.root, 'only');
    mkdirSync(bin);
    for (const name of [...tools.filter((tool) => tool !== leave), 'docker']) {
      const from =
        name === 'docker'
          ? join(c.root, 'bin/docker')
          : (process.env.PATH ?? '')
              .split(delimiter)
              .map((dir) => join(dir, name))
              .find((p) => existsSync(p));
      if (from && name !== leave) symlinkSync(from, join(bin, name));
    }
    return bin;
  };
  for (const [leave, says] of [
    ['docker', /Docker is not installed/],
    ['git', /`git` is missing/],
    ['bash', /`bash` is missing/],
    ['curl', /`curl` is missing/],
    ['tar', /`tar` is missing/],
  ]) {
    const c = computer(t, w);
    const bin = only(c, leave);
    if (leave === 'docker') rmSync(join(bin, 'docker'), { force: true });
    const r = await c.run(['--yes'], { more: { PATH: bin } });
    assert.notEqual(r.status, 0, leave);
    assert.match(r.err, says, leave);
    assert.deepEqual(w.requests, []);
    untouched(c);
  }
  // A Mac without Apple's developer tools: `git` is there, and only asks to install them.
  const mac = computer(t, w);
  const bin = only(mac, 'git');
  writeFileSync(join(bin, 'git'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const r = await mac.run(['--yes'], { more: { PATH: bin } });
  assert.notEqual(r.status, 0);
  assert.match(r.err, /`git` is missing/);
  assert.deepEqual(w.requests, []);
  untouched(mac);
  // No Docker, for a person: the message names Docker Desktop, and its page opens in the browser. Never with --yes or --no-open,
  // and not with no display.
  const link =
    process.platform === 'darwin'
      ? 'https://docs.docker.com/desktop/setup/install/mac-install/'
      : 'https://docs.docker.com/desktop/setup/install/linux/';
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  for (const [flags, display, opens] of [
    [[], ':0', true],
    [['--no-open'], ':0', false],
    [['--yes'], ':0', false],
    ...(process.platform === 'darwin' ? [] : [[[], '', false]]),
  ]) {
    const c = computer(t, w);
    const bin = only(c, 'docker');
    rmSync(join(bin, 'docker'), { force: true });
    writeFileSync(join(bin, opener), `#!/bin/sh\necho "$*" >> '${c.root}/opened'\n`);
    chmodSync(join(bin, opener), 0o755);
    const r = await c.run(flags, { more: { PATH: bin, DISPLAY: display } });
    assert.notEqual(r.status, 0);
    assert.match(r.err, /Docker is not installed\. Install .*, start it, and run this again:/);
    assert.ok(r.err.includes(`: ${link}\n`), r.err);
    if (process.platform === 'linux') assert.match(r.err, /On a server, Docker Engine: https:\/\/docs\.docker\.com\/engine\/install\/\n/);
    assert.equal(
      existsSync(join(c.root, 'opened')) ? readFileSync(join(c.root, 'opened'), 'utf8') : '',
      opens ? `${link}\n` : '',
      flags.join(' '),
    );
    untouched(c);
  }
});

// ---- The folder ----

test('a folder with other files in it is refused, and a file in its place too', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  mkdirSync(c.dir);
  writeFileSync(join(c.dir, 'notes.txt'), 'mine\n');
  const r = await c.run(['--yes']);
  assert.notEqual(r.status, 0);
  assert.match(r.err, /has files that are not Madison/);
  assert.equal(readFileSync(join(c.dir, 'notes.txt'), 'utf8'), 'mine\n');
  const other = join(c.root, 'a-file');
  writeFileSync(other, 'x');
  assert.match((await c.run(['--yes', '--dir', other])).err, /has files that are not Madison/);
  assert.deepEqual(w.requests, []);
});

test('--dir and MADISON_DIR choose the folder, and a relative one is made from where it runs', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  assert.equal((await c.run(['--yes', '--dir', join(c.root, 'one')])).status, 0);
  assert.ok(existsSync(join(c.root, 'one/compose.yaml')));
  assert.equal((await c.run(['--yes'], { more: { MADISON_DIR: join(c.root, 'two') } })).status, 0);
  assert.ok(existsSync(join(c.root, 'two/compose.yaml')));
  assert.equal((await c.run(['--yes', '--dir=three'])).status, 0);
  assert.ok(existsSync(join(c.root, 'three/compose.yaml')));
  assert.ok(!existsSync(c.dir));
});

test('a folder that is installed already is not downloaded again, and setup goes on', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  assert.equal((await c.run(['--yes'])).status, 0);
  const before = w.requests.length;
  writeFileSync(join(c.dir, '.env'), 'SECRET=keep\n');
  const r = await c.run(['--yes']);
  assert.equal(r.status, 0, r.said);
  assert.ok(
    w.requests.slice(before).every((line) => !line.includes('/release/')),
    'it downloaded again',
  );
  assert.equal(readFileSync(join(c.dir, '.env'), 'utf8'), 'SECRET=keep\n');
});

test('a set-up that stops says how to go on, and names the lines above only when there is a reason in them', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  assert.equal((await c.run(['--yes'])).status, 0);
  for (const [code, says] of [
    [1, 'The set-up did not finish. The lines above say why. Then run the same command again'],
    [130, 'The set-up did not finish. Run the same command again'],
  ]) {
    writeFileSync(join(c.dir, 'scripts/setup'), `#!/bin/sh\nexit ${code}\n`);
    const r = await c.run(['--yes']);
    assert.equal(r.status, 1);
    assert.ok(r.said.includes(says), `${code}: ${r.said}`);
  }
});

test('a folder of another release keeps its files and says how to update', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  mkdirSync(join(c.dir, 'scripts'), { recursive: true });
  writeFileSync(join(c.dir, 'compose.yaml'), COMPOSE('0.8.0'));
  writeFileSync(join(c.dir, 'scripts/setup'), SETUP);
  writeFileSync(join(c.dir, '.madison-release'), '0.8.0\n');
  const r = await c.run(['--yes']);
  assert.equal(r.status, 0, r.said);
  assert.match(r.out, /This folder has Madison 0\.8\.0, and this script is for 0\.9\.0/);
  assert.equal(readFileSync(join(c.dir, 'compose.yaml'), 'utf8'), COMPOSE('0.8.0'));
  assert.ok(w.requests.every((line) => !line.includes('/release/')));
});

test('a git clone is used as it is, and a half install is finished without touching .env or company/', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const clone = computer(t, w);
  mkdirSync(join(clone.dir, 'scripts'), { recursive: true });
  writeFileSync(join(clone.dir, 'compose.yaml'), COMPOSE('0.9.0'));
  writeFileSync(join(clone.dir, 'scripts/setup'), SETUP);
  assert.equal((await clone.run(['--yes'])).status, 0);
  assert.ok(!existsSync(join(clone.dir, '.madison-release')), 'a clone got a marker');
  assert.ok(w.requests.every((line) => !line.includes('/release/')));

  const half = computer(t, w);
  mkdirSync(join(half.dir, 'company'), { recursive: true });
  writeFileSync(join(half.dir, 'company/madison.yaml'), 'mine\n');
  writeFileSync(join(half.dir, '.env'), 'SECRET=keep\n');
  writeFileSync(join(half.dir, '.madison-release'), '0.9.0\n');
  assert.equal((await half.run(['--yes'])).status, 0);
  assert.equal(readFileSync(join(half.dir, 'company/madison.yaml'), 'utf8'), 'mine\n');
  assert.equal(readFileSync(join(half.dir, '.env'), 'utf8'), 'SECRET=keep\n');
  assert.ok(existsSync(join(half.dir, 'compose.yaml')));
});

test('it does not write through a link of the install folder', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  const elsewhere = join(c.root, 'elsewhere');
  mkdirSync(elsewhere);
  mkdirSync(c.dir);
  writeFileSync(join(c.dir, '.madison-release'), '0.9.0\n');
  symlinkSync(elsewhere, join(c.dir, 'scripts'));
  const r = await c.run(['--yes']);
  assert.notEqual(r.status, 0);
  assert.match(r.err, /is a link/);
  assert.deepEqual(readdirSync(elsewhere), []);
  // And the marker of a link.
  const d = computer(t, w);
  mkdirSync(d.dir);
  const target = join(d.root, 'target');
  writeFileSync(target, 'mine\n');
  symlinkSync(target, join(d.dir, '.madison-release'));
  assert.match((await d.run(['--yes'])).err, /is a link|has files that are not Madison/);
  assert.equal(readFileSync(target, 'utf8'), 'mine\n');
});

test('a file that cannot be written stops it before compose.yaml, and a second run finishes the install', async (t) => {
  if (process.getuid?.() === 0) return t.skip('root can write anywhere');
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  mkdirSync(join(c.dir, 'defaults'), { recursive: true });
  writeFileSync(join(c.dir, '.madison-release'), '0.9.0\n');
  chmodSync(join(c.dir, 'defaults'), 0o555);
  t.after(() => {
    try {
      chmodSync(join(c.dir, 'defaults'), 0o755);
    } catch {}
  });
  const r = await c.run(['--yes']);
  assert.notEqual(r.status, 0);
  assert.match(r.err, /I could not write/);
  assert.ok(!existsSync(join(c.dir, 'compose.yaml')), 'compose.yaml was placed after a failed copy');
  assert.equal(c.log(), null, 'setup ran');
  assert.deepEqual(c.left(), []);
  chmodSync(join(c.dir, 'defaults'), 0o755);
  assert.equal((await c.run(['--yes'])).status, 0);
  assert.ok(existsSync(join(c.dir, 'defaults/CLAUDE.md')) && existsSync(join(c.dir, 'compose.yaml')));
});

test('a secret that the caller exported under the names of this script does not reach the programs that it starts', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries())) });
  const c = computer(t, w);
  c.secrets();
  const r = await c.run(YES(c), {
    more: {
      ZERNIO_KEY: 'exported-by-the-caller',
      CLAUDE_TOKEN: 'exported-by-the-caller',
      SECRET_VALUE: 'exported-by-the-caller',
      OPENAI_FROM_ENV: 'exported-by-the-caller',
      GEMINI_FROM_ENV: 'exported-by-the-caller',
    },
  });
  assert.equal(r.status, 0, r.said);
  assert.match(c.log(), /zernio-key-in-env:\n/, 'a name of the script is in the environment of setup');
  assert.equal(w.signIns[0].body, JSON.stringify({ key: KEY }));
});

test('the setup of this repository takes the flags that install.sh gives it', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'madison setup flags '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'release');
  for (const path of ['scripts/setup', '.env.example', 'compose.yaml', 'examples/company'])
    cpSync(join(REPO, path), join(dir, path), { recursive: true });
  writeFileSync(
    join(dir, '.madison-release'),
    `${/MADISON_VERSION:-(\d+\.\d+\.\d+)\}/.exec(readFileSync(join(dir, 'compose.yaml'), 'utf8'))[1]}\n`,
  );
  mkdirSync(join(root, 'bin'));
  writeFileSync(join(root, 'bin/docker'), '#!/bin/sh\necho other_postgres\n', { mode: 0o755 });
  mkdirSync(join(root, 'home'));
  writeFileSync(join(root, 'home/.gitconfig'), '[user]\n\tname = The Person\n\temail = person@example.com\n');
  const env = {
    PATH: `${join(root, 'bin')}${delimiter}${process.env.PATH}`,
    HOME: join(root, 'home'),
    GIT_CONFIG_NOSYSTEM: '1',
    MADISON_COMPANY_NAME: 'Acme Co',
    MADISON_UID: String(process.getuid?.() ?? 1000),
  };
  // The two flags of install.sh, and --no-start in place of the start (there is no Docker here).
  const out = spawnSync('bash', ['scripts/setup', '--browser', '--yes', '--no-start'], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.ok(existsSync(join(dir, '.env')) && existsSync(join(dir, 'company')));
});

test('the temporary folder is gone after a stop, and a TMPDIR with a trailing slash works', async (t) => {
  const w = await world(t, { files: release(tarGz(releaseEntries()), { wrongSum: true }) });
  const c = computer(t, w);
  const r = await c.run(['--yes'], { more: { TMPDIR: `${join(c.root, 'tmp')}/` } });
  assert.notEqual(r.status, 0);
  assert.deepEqual(c.left(), []);
});

// ---- The release files ----

/**
 * The files that Madison names to a person and that the install in `dir` does not have: the guides and scripts in its messages (of the
 * apps, the images and the install's own scripts), and the links between the guides.
 */
function missingPaths(dir) {
  const sources = execFileSync('git', ['ls-files', 'apps/*/src/*', 'apps/web', 'infra/docker', 'scripts'], { cwd: REPO, encoding: 'utf8' })
    .split('\n')
    .filter((path) => path && !/\.test\.|__tests__|\.(md|svg|png|webp|ico|woff2)$|^scripts\/.+\//.test(path));
  const named = new Set();
  for (const path of sources)
    for (const line of readFileSync(join(REPO, path), 'utf8').split('\n')) {
      if (/^\s*(\/\/|\*|\/\*|#)/.test(line)) continue;
      for (const [name] of line
        .replace(/\s\/\/ .*$/, '')
        .matchAll(/(?<![\w/.-])(docs\/[\w/-]+\.md|scripts\/(?:setup|backup|restore|new-owner)\b)/g))
        named.add(name);
    }
  assert.ok(named.has('docs/user/claude-login.md') && named.has('scripts/setup'), [...named].join(' '));
  const guides = readdirSync(join(dir, 'docs/user'));
  for (const guide of guides)
    for (const [, link] of readFileSync(join(dir, 'docs/user', guide), 'utf8').matchAll(/\]\((?!https?:|#)([^)#]+)/g))
      named.add(`docs/user/${link}`);
  return [...named].filter((path) => !existsSync(join(dir, path)));
}

test('scripts/release/release-assets makes an archive, a pinned script and the sums, the same each time, and an install runs on them', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'madison assets '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  const me = {
    GIT_AUTHOR_NAME: 'A Person',
    GIT_AUTHOR_EMAIL: 'person@example.com',
    GIT_COMMITTER_NAME: 'A Person',
    GIT_COMMITTER_EMAIL: 'person@example.com',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, ...me } }).trim();
  mkdirSync(repo);
  git('init', '-q');
  const listed = execFileSync('sh', [join(REPO, 'scripts/install.sh'), '--list-files'], { encoding: 'utf8' })
    .trim()
    .split('\n');
  assert.ok(listed.includes('compose.yaml') && listed.includes('defaults') && listed.includes('examples/company'));
  for (const path of [...listed, 'scripts/install.sh', 'scripts/release/release-assets', 'SECURITY.md', '.github/workflows/release.yml']) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    cpSync(join(REPO, path), join(repo, path), { recursive: true });
  }
  git('add', '.');
  git('commit', '-q', '-m', 'one');
  const version = /MADISON_VERSION:-(\d+\.\d+\.\d+)\}/.exec(readFileSync(join(repo, 'compose.yaml'), 'utf8'))[1];
  const make = (out) =>
    execFileSync('bash', [join(repo, 'scripts/release/release-assets'), version, 'HEAD', out], {
      encoding: 'utf8',
      env: { ...process.env, ...me },
    });
  make(join(root, 'out1'));
  make(join(root, 'out2'));
  const names = readdirSync(join(root, 'out1')).sort();
  assert.deepEqual(names, ['SHA256SUMS', 'install.sh', `madison-${version}.tar.gz`]);
  for (const name of names)
    assert.deepEqual(readFileSync(join(root, 'out1', name)), readFileSync(join(root, 'out2', name)), `${name} changes between two runs`);
  // The archive: the top folder, the listed paths, and not the app.
  const inside = execFileSync('tar', ['-tzf', join(root, 'out1', `madison-${version}.tar.gz`)], { encoding: 'utf8' })
    .trim()
    .split('\n');
  assert.ok(inside.every((name) => name.startsWith(`madison-${version}/`)));
  assert.ok(inside.includes(`madison-${version}/compose.yaml`) && inside.includes(`madison-${version}/scripts/setup`));
  assert.ok(!inside.some((name) => name.includes('SECURITY') || name.includes('.github') || name.includes('install.sh')));
  // The script is pinned, and is the same as the one of the repository in all else.
  const pinned = readFileSync(join(root, 'out1/install.sh'), 'utf8');
  assert.equal(pinned, SCRIPT.replace('@PINNED_VERSION@', version));
  // An install on these files, with a `bash` that only writes down how it was called (the real setup needs Docker).
  const files = Object.fromEntries(names.map((name) => [name, readFileSync(join(root, 'out1', name))]));
  const w = await world(t, { files });
  const c = computer(t, w);
  c.put('bin/bash', `#!/bin/sh\necho "$PWD: $*" > "${c.root}/bash.log"\nexec /bin/sh -c 'exit 0'\n`, 0o755);
  const r = await c.run(['--yes'], { text: pinned });
  assert.equal(r.status, 0, r.said);
  assert.ok(readFileSync(join(c.root, 'bash.log'), 'utf8').endsWith('scripts/setup --browser --yes\n'));
  assert.equal(readFileSync(join(c.dir, '.madison-release'), 'utf8'), `${version}\n`);
  for (const file of [
    'compose.yaml',
    'scripts/setup',
    'examples/company/madison.yaml',
    'defaults/CLAUDE.md',
    'docs/user/self-hosting.md',
    'scripts/backup',
    '.env.example',
  ])
    assert.ok(existsSync(join(c.dir, file)), file);
  assert.ok(!existsSync(join(c.dir, 'scripts/install.sh')));
  assert.deepEqual(missingPaths(c.dir), []);
  // A wrong version, a folder that is there, and a ref that has another install.sh are refused.
  assert.throws(
    () => execFileSync('bash', [join(repo, 'scripts/release/release-assets'), '9.9.9', 'HEAD', join(root, 'out3')], { stdio: 'pipe' }),
    /compose\.yaml at/,
  );
  assert.throws(() => make(join(root, 'out1')), /is there already/);
  writeFileSync(join(repo, 'scripts/install.sh'), `${SCRIPT}\n# changed\n`);
  git('commit', '-q', '-am', 'two');
  writeFileSync(join(repo, 'scripts/install.sh'), `${SCRIPT}\n# changed again\n`);
  assert.throws(() => make(join(root, 'out4')), /is not the one of HEAD/);
});
