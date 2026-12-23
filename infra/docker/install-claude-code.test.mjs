import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { install, sdkOfLock } from './install-claude-code.mjs';

// A proxy of this computer would get the requests to the server below.
for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) delete process.env[name];

const root = mkdtempSync(join(tmpdir(), 'install-test-'));
/** Sends the files in `root`. A test can put its own answer in `answer`. */
const files = (request, response) => {
  const path = join(root, request.url);
  if (existsSync(path)) response.end(readFileSync(path));
  else response.writeHead(404).end();
};
let answer;
const server = createServer((request, response) => answer(request, response));
before(() => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)));
after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(root, { recursive: true, force: true });
});
const url = (path) => `http://127.0.0.1:${server.address().port}${path.slice(root.length)}`;
const NOWHERE = 'http://127.0.0.1:1';

const hash = (algorithm, encoding, bytes) => createHash(algorithm).update(bytes).digest(encoding);

let options;
let lines;
let number = 0;
beforeEach(() => {
  answer = files;
  const here = join(root, `${(number += 1)}`);
  mkdirSync(join(here, 'releases/1.0.0/linux-x64'), { recursive: true });
  mkdirSync(join(here, 'releases/1.0.1/linux-x64'), { recursive: true });
  writeFileSync(join(here, 'releases/1.0.0/linux-x64/claude'), 'program 1');
  writeFileSync(join(here, 'releases/1.0.1/linux-x64/claude'), 'program 2');
  mkdirSync(join(here, 'package'));
  writeFileSync(join(here, 'package/sdk.mjs'), 'sdk 1');
  execFileSync('tar', ['-czf', join(here, 'sdk.tgz'), '-C', here, 'package']);
  lines = [];
  options = {
    release: { version: '1.0.0', sha256: { 'linux-x64': hash('sha256', 'hex', 'program 1') } },
    lock: {
      packages: {
        'node_modules/@anthropic-ai/claude-agent-sdk': {
          version: '0.1.0',
          resolved: url(join(here, 'sdk.tgz')),
          integrity: `sha512-${hash('sha512', 'base64', readFileSync(join(here, 'sdk.tgz')))}`,
        },
      },
    },
    platform: 'linux-x64',
    claudeFolder: join(here, 'claude'),
    sdkFolder: join(here, 'sdk'),
    releases: url(join(here, 'releases')),
    retries: 0,
    log: (line) => lines.push(line),
  };
});
const sdk = () => options.lock.packages['node_modules/@anthropic-ai/claude-agent-sdk'];

test('installs both, and a second start downloads nothing', async () => {
  await install(options);
  assert.equal(statSync(join(options.claudeFolder, 'claude')).mode & 0o777, 0o711);
  assert.equal(readFileSync(join(options.sdkFolder, 'sdk.mjs'), 'utf8'), 'sdk 1');
  await install({ ...options, releases: NOWHERE });
  assert.match(lines[2], /is there/);
  assert.match(lines[3], /is there/);
});

test('a wrong checksum of Claude Code stops, and leaves no program', async () => {
  options.release.sha256['linux-x64'] = '0'.repeat(64);
  await assert.rejects(install(options), /wrong checksum/);
  assert.ok(!existsSync(join(options.claudeFolder, 'claude')));
  assert.ok(!existsSync(join(options.claudeFolder, 'claude.new')));
});

test('a wrong checksum of the SDK stops, and the next start tries again', async () => {
  const right = sdk().integrity;
  sdk().integrity = `sha512-${'A'.repeat(86)}==`;
  await assert.rejects(install(options), /wrong checksum/);
  assert.ok(!existsSync(join(options.sdkFolder, 'sdk.mjs')));
  sdk().integrity = right;
  await install(options);
  assert.ok(existsSync(join(options.sdkFolder, 'sdk.mjs')));
});

test('another version replaces the program, and a changed program is replaced too', async () => {
  await install(options);
  options.release = { version: '1.0.1', sha256: { 'linux-x64': hash('sha256', 'hex', 'program 2') } };
  await install(options);
  assert.equal(
    execFileSync('sha256sum', [join(options.claudeFolder, 'claude')], { encoding: 'utf8' }).slice(0, 64),
    hash('sha256', 'hex', 'program 2'),
  );
});

test('an update that fails leaves both old ones in place', async () => {
  await install(options);
  const next = { ...options, release: { version: '1.0.1', sha256: { 'linux-x64': hash('sha256', 'hex', 'program 2') } } };
  next.lock = {
    packages: {
      'node_modules/@anthropic-ai/claude-agent-sdk': {
        ...sdk(),
        version: '0.2.0',
        resolved: NOWHERE,
        integrity: `sha512-${'A'.repeat(86)}==`,
      },
    },
  };
  await assert.rejects(install(next), /could not download http:\/\/127\.0\.0\.1:1/);
  await install({ ...options, releases: NOWHERE });
  assert.deepEqual(
    lines.slice(-2).map((line) => line.endsWith(': is there')),
    [true, true],
  );
  assert.equal(readFileSync(join(options.sdkFolder, 'sdk.mjs'), 'utf8'), 'sdk 1');
});

test('a new SDK replaces every file of the old one', async () => {
  await install(options);
  writeFileSync(join(options.sdkFolder, 'old-file'), '');
  writeFileSync(join(options.sdkFolder, '.installed'), 'another version');
  await install(options);
  assert.deepEqual(readdirSync(options.sdkFolder).sort(), ['.installed', 'sdk.mjs']);
});

test('a download that fails says which, and another platform stops', async () => {
  await assert.rejects(install({ ...options, releases: NOWHERE }), /could not download http:\/\/127\.0\.0\.1:1/);
  await assert.rejects(install({ ...options, platform: 'linux-riscv64' }), /no Claude Code for linux-riscv64/);
});

test('a connection that breaks halfway is tried again, and so is an error of the server', async () => {
  const broken = [
    (response) => response.writeHead(503).end(),
    (response) => response.writeHead(200, { 'content-length': 9 }).write('prog', () => response.destroy()),
  ];
  answer = (request, response) => (broken.length > 0 ? broken.shift()(response) : files(request, response));
  await assert.rejects(install(options), /could not download .*: the server answered 503/);
  broken.unshift((response) => response.writeHead(503).end());
  await install({ ...options, retries: 2 });
  assert.equal(broken.length, 0);
  assert.match(lines[0], /installed/);
});

test('a redirect is followed', async () => {
  answer = (request, response) =>
    request.url.startsWith('/moved')
      ? files({ url: request.url.slice('/moved'.length) }, response)
      : response.writeHead(302, { location: `/moved${request.url}` }).end();
  await install(options);
  assert.match(lines[0], /installed/);
});

test('a slow download goes on as long as something comes', async () => {
  answer = async (request, response) => {
    if (!request.url.endsWith('/claude')) return files(request, response);
    for (const letter of 'program 1') {
      response.write(letter);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    response.end();
  };
  await install({ ...options, patience: 400 });
  assert.match(lines[0], /installed/);
});

/** The install in a process of its own: how it ends, and what it says. */
const inProcess = (env) =>
  new Promise((resolve) => {
    const { log, ...rest } = options;
    const code = `import { install } from ${JSON.stringify(new URL('install-claude-code.mjs', import.meta.url).href)};
      try { await install(${JSON.stringify(rest)}); } catch (error) { console.log(error.message); }`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { PATH: process.env.PATH, ...env }, timeout: 5000 });
    let output = '';
    child.stdout.on('data', (data) => (output += data));
    child.on('close', (status, signal) => resolve({ output, status: signal ?? status }));
  });

test('an error with an answer that never ends does not keep the process alive', async () => {
  answer = (request, response) => response.writeHead(503).write('wait');
  const { output, status } = await inProcess({});
  assert.match(output, /the server answered 503/);
  assert.equal(status, 0);
});

test('uses the proxy of the environment, and names a wrong one only when there is something to download', async () => {
  const asked = [];
  server.once('connect', (request, socket) => {
    asked.push(request.url);
    socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
  });
  options.releases = 'http://downloads.example';
  assert.match((await inProcess({ HTTP_PROXY: url(root) })).output, /could not download .*Proxy response \(502\)/);
  assert.deepEqual(asked, ['downloads.example:80']);
  for (const wrong of ['socks5h://127.0.0.1:1', 'http://someone:pass/word@127.0.0.1:1']) {
    const { output } = await inProcess({ HTTP_PROXY: wrong });
    assert.match(output, /HTTP_PROXY is not an address/);
    assert.doesNotMatch(output, /word/);
  }
  options.releases = url(join(root, `${number}`, 'releases'));
  await install(options);
  assert.match((await inProcess({ HTTP_PROXY: 'socks5h://127.0.0.1:1' })).output, /is there[^]*is there/);
});

test('a connection that stands still is stopped', async () => {
  answer = (request, response) => {
    response.writeHead(200, { 'content-length': 9 });
    response.write('prog');
  };
  await assert.rejects(install({ ...options, patience: 200 }), /could not download .*: nothing came for 0\.2 seconds/);
});

test('the SDK of the real lock file: version, address and checksum', () => {
  const lock = readFileSync(join(import.meta.dirname, '../..', 'pnpm-lock.yaml'), 'utf8');
  const wanted = sdkOfLock(lock).packages['node_modules/@anthropic-ai/claude-agent-sdk'];
  const version = lock.match(/^ {2}'@anthropic-ai\/claude-agent-sdk@(\d[^':(]*)':/m)[1];
  assert.equal(wanted.version, version);
  assert.match(wanted.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
  assert.equal(wanted.resolved, `https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-${version}.tgz`);
  // An entry with peers after the version, or with no entry, is not taken for it.
  assert.deepEqual(sdkOfLock("  '@anthropic-ai/claude-agent-sdk@1.0.0(zod@4.0.0)':\n    dependencies: {}\n"), { packages: {} });
  assert.deepEqual(sdkOfLock(''), { packages: {} });
});

/** Runs infra/docker/install-claude-code on a made-up program, with one second for node to end. */
const runs = (name, program) => {
  const path = join(root, `${name}.mjs`);
  writeFileSync(
    path,
    `import { writeFileSync } from 'node:fs';\nconst done = (code) => writeFileSync(process.env.MADISON_INSTALL_RESULT, String(code));\n${program}`,
  );
  const { status, stdout, stderr } = spawnSync(new URL('./install-claude-code', import.meta.url).pathname, [path], {
    encoding: 'utf8',
    env: { ...process.env, MADISON_INSTALL_EXIT_LIMIT: '1' },
    timeout: 20_000,
  });
  return { status, stdout, stderr };
};

test('the container ends with the result of the work when node hangs after it', () => {
  for (const code of [0, 1]) {
    const run = runs(`hangs-${code}`, `console.log('the work'); done(${code}); setInterval(() => {}, 1000);`);
    assert.equal(run.status, code);
    assert.equal(run.stdout, 'the work\n');
    assert.match(run.stderr, /node did not end in 1 seconds/);
  }
});

test('the installer itself writes its result before it ends', () => {
  // A copy without the files beside it: it fails at once, with no download.
  const path = join(root, 'alone.mjs');
  const result = join(root, 'alone.result');
  copyFileSync(new URL('./install-claude-code.mjs', import.meta.url), path);
  const { status, stderr } = spawnSync(process.execPath, [path], {
    encoding: 'utf8',
    env: { ...process.env, MADISON_INSTALL_RESULT: result },
    timeout: 20_000,
  });
  assert.equal(status, 1);
  assert.match(stderr, /^FATAL /);
  assert.equal(readFileSync(result, 'utf8'), '1');
});

test('work that takes longer than that limit goes on, and a node that ends by itself gives its own result', () => {
  const slow = runs('slow', `setTimeout(() => { console.log('late'); done(0); }, 2500);`);
  assert.deepEqual({ status: slow.status, stdout: slow.stdout }, { status: 0, stdout: 'late\n' });
  assert.equal(runs('crash', 'process.exit(7);').status, 7);
});

test('a stop of the container stops the work', async () => {
  const path = join(root, 'stop.mjs');
  writeFileSync(path, `console.log('up'); setInterval(() => {}, 1000);`);
  const child = spawn(new URL('./install-claude-code', import.meta.url).pathname, [path], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve) => child.stdout.once('data', resolve));
  child.kill('SIGTERM');
  const code = await new Promise((resolve) => child.once('close', resolve));
  assert.equal(code, 143);
});
