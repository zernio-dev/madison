// The sandbox image (infra/sandbox), which this Worker's wrangler.jsonc builds: its pins, its build context and its meter.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const dockerfile = read('infra/sandbox/Dockerfile');

test('sandbox-shim comes from the cloudflare/sandbox tag of the installed @cloudflare/sandbox', () => {
  const version = JSON.parse(read('infra/worker/package.json')).dependencies['@cloudflare/sandbox'];
  const tag = /docker\.io\/cloudflare\/sandbox:([^@\s]+)@sha256:[0-9a-f]{64}/.exec(dockerfile)?.[1];
  assert.equal(tag, version);
});

test('the CLIs use the self-hosted pins and fetch scripts', () => {
  for (const file of [
    'infra/docker/get-codex.mjs',
    'infra/docker/codex.json',
    'infra/docker/get-gemini-cli.mjs',
    'infra/docker/gemini-cli.json',
    'infra/docker/claude-code.json',
  ]) {
    assert.ok(dockerfile.includes(file), file);
  }
});

test('Codex has its code mode host next to it, or it cannot run a tool', () => {
  assert.match(dockerfile, /^COPY --from=codex \/codex\/codex \/codex\/codex-code-mode-host \/usr\/local\/bin\/$/m);
});

test('every file the Dockerfile copies from the context is let in by the root .dockerignore', () => {
  // Wrangler builds the image from the repository root with the root .dockerignore: an allow-list after `*`.
  const ignore = read('.dockerignore');
  assert.match(ignore, /^\*$/m);
  const allowed = ignore
    .split('\n')
    .filter((l) => l.startsWith('!'))
    .map((l) => l.slice(1));
  const copied = new Set<string>();
  for (const match of dockerfile.matchAll(/^COPY (?!--from)(?:--\S+ )*(.+?) \S+$/gm)) {
    for (const src of match[1]!.split(/\s+/)) copied.add(src);
  }
  assert.ok(copied.size > 5, [...copied].join(' '));
  for (const src of copied)
    assert.ok(
      allowed.some((a) => src === a || src.startsWith(`${a}/`)),
      `${src} is not let in`,
    );
  // Of infra/, only docker/ and the image's three scripts; of a company's files, only the public templates.
  assert.deepEqual(allowed.filter((a) => /^infra(?!\/docker$)/.test(a)).sort(), [
    'infra/sandbox/agent-folder.mts',
    'infra/sandbox/get-claude-code.mjs',
    'infra/sandbox/meter.mjs',
  ]);
  assert.deepEqual(
    allowed.filter((a) => /^(?:examples|company|knowledge)/.test(a)),
    ['examples/company'],
  );
});

test('the meter runs a command and prints one JSON line', { skip: process.platform !== 'linux' && 'the meter reads /proc' }, () => {
  const meter = fileURLToPath(new URL('infra/sandbox/meter.mjs', root));
  const out = execFileSync(
    process.execPath,
    [
      meter,
      '--interval',
      '50',
      '--',
      process.execPath,
      '-e',
      'const a = Buffer.alloc(40 * 1024 * 1024, 1); setTimeout(() => console.log("ok", a.length), 300)',
    ],
    { encoding: 'utf8' },
  );
  const lines = out.trim().split('\n');
  assert.equal(lines.length, 1);
  const r = JSON.parse(lines[0]!);
  assert.equal(r.exitCode, 0);
  assert.equal(r.stdout, `ok ${40 * 1024 * 1024}\n`);
  assert.ok(r.peakTreeRssMiB >= 40, String(r.peakTreeRssMiB));
  const slow = JSON.parse(execFileSync(process.execPath, [meter, '--timeout', '200', '--', 'sleep', '5'], { encoding: 'utf8' }));
  assert.equal(slow.timedOut, true);
  assert.equal(slow.exitCode, null);
});
