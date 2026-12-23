// Runs the real gitleaks: the first run downloads it.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./secret-scan', import.meta.url));
const made = [];
after(() => made.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

function folderWith(files) {
  const folder = mkdtempSync(join(tmpdir(), 'secret-scan-test-'));
  made.push(folder);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
  return folder;
}
const run = (folder) => {
  const { status, stdout, stderr } = spawnSync(SCRIPT, [folder], { encoding: 'utf8' });
  return { status, output: stdout + stderr };
};
/** Made up here, so that no file of the repository holds one. */
const token = `ghp_${randomBytes(18).toString('hex')}`;
const line = `token = "${token}"\n`;

test('finds a key in every kind of file, also in those that gitleaks skips by name, and never shows it', () => {
  const files = {
    'a.txt': line,
    'server/package-lock.json': `{"x":"${token}"}`,
    'package-lock.json': `{"x":"${token}"}`,
    'pnpm-lock.yaml': line,
    'logo.svg': `<svg><!-- ${line} --></svg>`,
    'photo.png': Buffer.concat([Buffer.from([0x89, 0]), Buffer.from(line)]),
    'node_modules/x/index.js': line,
    '.gitleaks.toml': line,
    'utf16.txt': Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(line, 'utf16le')]),
    'utf16be.txt': Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(line, 'utf16le').swap16()]),
    'verification-metadata.xml': line,
    'marked.js': `${line.trim()} // gitleaks:allow\n`,
  };

  const { status, output } = run(folderWith(files));

  assert.equal(status, 1, output);
  for (const path of Object.keys(files)) assert.ok(output.includes(`${path}:`), `${path} in:\n${output}`);
  assert.ok(!output.includes(token));
});

test('keeps the rules that gitleaks has for one kind of file', () => {
  const secret = `apiVersion: v1\nkind: Secret\nmetadata:\n  name: x\ndata:\n  password: ${randomBytes(24).toString('base64')}\n`;

  const { status, output } = run(folderWith({ 'deploy/secret.yaml': secret }));

  assert.equal(status, 1);
  assert.match(output, /deploy\/secret\.yaml:\d+ kubernetes-secret-yaml/);
});

test('finds the keys of this product that gitleaks has no rule for', () => {
  const files = {
    'claude.env': `CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-${randomBytes(60).toString('base64url')}AA`,
    'claude-user.env': `ANTHROPIC_API_KEY=sk-ant-usr-${randomBytes(60).toString('base64url')}AA`,
    'zernio.md': `Use the key sk_${randomBytes(32).toString('hex')} for this.`,
    'db.json': `{"url":"postgresql://app:${randomBytes(12).toString('hex')}@db.example/main"}`,
  };
  const { status, output } = run(folderWith(files));
  assert.equal(status, 1);
  for (const [path, rule] of [
    ['claude.env', 'claude-token'],
    ['claude-user.env', 'claude-token'],
    ['zernio.md', 'zernio-key'],
    ['db.json', 'database-password'],
  ])
    assert.ok(output.includes(`${path}:1 ${rule}`), output);

  const inJson = {
    'claude.json': `sk-ant-oat01-${randomBytes(60).toString('base64url')}`,
    'zernio.json': `sk_${randomBytes(32).toString('hex')}`,
    'db.json': `postgres://app:${randomBytes(12).toString('hex')}@h/x`,
  };
  const afterBreak = run(
    folderWith(Object.fromEntries(Object.entries(inJson).map(([path, key]) => [path, JSON.stringify({ text: `my key:\n${key}` })]))),
  );
  for (const path of Object.keys(inJson)) assert.ok(afterBreak.output.includes(`${path}:1`), afterBreak.output);

  for (const start of ['%23', '$', '*', '<', '{', '[']) {
    for (const scheme of ['postgres', 'postgresql+asyncpg', 'mysql2', 'POSTGRES'])
      assert.equal(
        run(folderWith({ 'a.env': `${scheme}://app:${start}${randomBytes(12).toString('hex')}@h/x` })).status,
        1,
        `${scheme} ${start}`,
      );
  }

  const examples =
    'postgres://madison:madison@127.0.0.1/x postgres://postgres:postgres@localhost/x postgres://app:${DATABASE_PASSWORD}@host/x postgres://app:$DB_PASSWORD@host/x postgres://app:<your password>@host/x postgres://app:<password>@host/x postgres://app:********@host/x';
  assert.equal(run(folderWith({ 'README.md': examples })).status, 0);
});

test('reads a file that starts like a PDF or an archive, and gives the right line', () => {
  for (const start of ['%PDF-1.7', '{\\rtf1', '!<arch>', 'BZh9']) {
    const { status, output } = run(folderWith({ 'a.txt': `${start}\n${line}` }));
    assert.equal(status, 1, start);
    assert.match(output, /a\.txt:2 github-pat/);
  }
});

test('finds a key anywhere in a very long line or file', () => {
  for (const before of [59_980, 99_990, 124_980, 125_020]) {
    const { status } = run(
      folderWith({ 'long.json': `{"x":"${'ab '.repeat(before / 3)}","token":"${token}","y":"${'cd '.repeat(30_000)}"}` }),
    );
    assert.equal(status, 1, String(before));
  }
  const { output } = run(folderWith({ 'long.txt': `${'some words here\n'.repeat(9_000)}${line}` }));
  assert.match(output, /^long\.txt:9001 github-pat\nSecret scan: 1 findings/m);
});

test('the copy adds no finding, and a long text of wide characters hides none', () => {
  for (let i = 0; i < 6; i += 1) assert.equal(run(folderWith({ 'a.txt': `: ${randomBytes(12).toString('hex')}\n` })).status, 0);
  for (const before of [39_980, 41_600, 41_700, 60_000])
    assert.equal(
      run(folderWith({ 'a.txt': `${'\u4e2d'.repeat(before)} ${line.trim()} ${'\u4e2d'.repeat(60_000)}` })).status,
      1,
      String(before),
    );
});

test('a setting of the person cannot turn rules off', () => {
  const settings = join(folderWith({ 'none.toml': 'title = "no rules"\n' }), 'none.toml');

  assert.equal(spawnSync(SCRIPT, [folderWith({ 'a.txt': line })], { env: { ...process.env, GITLEAKS_CONFIG: settings } }).status, 1);
});

test('a scan that did not finish is not a pass', () => {
  const tools = folderWith({ warns: '#!/bin/sh\necho "ERR cannot read" >&2\nexit 0\n', stops: '#!/bin/sh\nexit 1\n' });
  const allow = fileURLToPath(new URL('./secret-scan-allow.txt', import.meta.url));
  for (const tool of ['warns', 'stops']) {
    chmodSync(join(tools, tool), 0o755);
    const { status, stderr } = spawnSync(
      'node',
      [fileURLToPath(new URL('./secret-scan.mjs', import.meta.url)), join(tools, tool), allow, tools],
      { encoding: 'utf8' },
    );
    assert.equal(status, 2);
    assert.match(stderr, /gitleaks did not finish/);
  }
  assert.equal(run(folderWith({ 'a/b': 'x', 'a:b': 'x' })).status, 2);
});

test('passes on a clean folder, and fails on a file that it cannot read', () => {
  assert.equal(run(folderWith({ 'a.txt': 'nothing here\n' })).status, 0);

  const { status, output } = run(folderWith({ 'dump.gz': Buffer.from([0x1f, 0x8b, 8, 0, 0]) }));
  assert.equal(status, 1);
  assert.match(output, /dump\.gz cannot be read/);
  assert.equal(run(folderWith({ 'utf32.txt': Buffer.from([0xff, 0xfe, 0, 0, 0x61, 0, 0, 0]) })).status, 1);
});

test('an allowed value passes in its file, and another key in that file does not', () => {
  const known = "apiKey: 'sk_live_1234567890'\n";

  assert.equal(run(folderWith({ 'apps/scheduler/src/node.test.ts': known })).status, 0);
  assert.equal(run(folderWith({ 'other.ts': known })).status, 1);
  const { status, output } = run(folderWith({ 'apps/scheduler/src/node.test.ts': known + line }));
  assert.equal(status, 1);
  assert.match(output, /node\.test\.ts:2 github-pat/);
});

test('a .gitleaksignore file does not hide a finding', () => {
  const ignore = ['a.txt', './a.txt', 'a.txt.txt'].map((path) => `${path}:github-pat:1`).join('\n');

  assert.equal(run(folderWith({ 'a.txt': line, '.gitleaksignore': ignore })).status, 1);
});

test('in a checkout it reads the tracked files only', () => {
  const folder = folderWith({ 'a.txt': 'fine\n', '.env': line });
  execFileSync('git', ['-C', folder, 'init', '-q']);
  execFileSync('git', ['-C', folder, 'add', 'a.txt']);
  assert.equal(run(folder).status, 0);

  execFileSync('git', ['-C', folder, 'add', '-f', '.env']);
  assert.equal(run(folder).status, 1);
});

test('an empty folder is not a pass', () => assert.equal(run(folderWith({})).status, 2));
