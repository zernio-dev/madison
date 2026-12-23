import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { badPlace, kindOf } from './image-scan.mjs';

const SCAN = join(dirname(fileURLToPath(import.meta.url)), 'image-scan.mjs');
const root = mkdtempSync(join(tmpdir(), 'image-scan-test-'));
after(() => rmSync(root, { recursive: true, force: true }));
writeFileSync(join(root, 'words.txt'), '[company]\nacme-secret-host\n');

let count = 0;
/** An OCI image folder with one layer per argument: { path: content }, or { path: { link } }. */
function image(layers, config = {}) {
  const layout = join(root, `image-${(count += 1)}`);
  mkdirSync(join(layout, 'blobs', 'sha256'), { recursive: true });
  const blob = (bytes, mediaType) => {
    const hex = createHash('sha256').update(bytes).digest('hex');
    writeFileSync(join(layout, 'blobs', 'sha256', hex), bytes);
    return { mediaType, digest: `sha256:${hex}`, size: bytes.length };
  };
  const made = layers.map((files, index) => {
    const folder = join(layout, `files-${index}`);
    mkdirSync(folder);
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      if (typeof content === 'object') symlinkSync(content.link, join(folder, path));
      else writeFileSync(join(folder, path), content);
    }
    return blob(execFileSync('tar', ['-czf', '-', '-C', folder, '.']), 'application/vnd.oci.image.layer.v1.tar+gzip');
  });
  const manifest = blob(
    Buffer.from(
      JSON.stringify({ config: blob(Buffer.from(JSON.stringify(config)), 'application/vnd.oci.image.config.v1+json'), layers: made }),
    ),
    'application/vnd.oci.image.manifest.v1+json',
  );
  writeFileSync(join(layout, 'index.json'), JSON.stringify({ manifests: [manifest] }));
  return layout;
}

function scan(layout, { strict = false, env = {} } = {}) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [SCAN, ...(strict ? ['--strict'] : []), layout], {
    encoding: 'utf8',
    env: { ...process.env, MADISON_PRIVATE_WORDS: join(root, 'words.txt'), IMAGE_SCAN_CANARY: '', ...env },
  });
  return { status, output: stdout + stderr };
}

const CLEAN = { 'app/apps/web/page.ts': 'export const a = 1;\n', 'usr/bin/tool': 'x' };

test('a clean image passes, also with --strict', () => {
  const { status, output } = scan(image([CLEAN]), { strict: true });
  assert.equal(status, 0, output);
});

test('a link to the place of Claude Code passes, and the program does not', () => {
  assert.equal(scan(image([{ ...CLEAN, 'usr/local/bin/claude': { link: '/opt/claude-code/claude' } }])).status, 0);
  assert.equal(scan(image([{ ...CLEAN, 'usr/local/bin/claude': 'program' }])).status, 1);
});

test('a file that a later layer deletes is found', () => {
  const { status, output } = scan(image([{ ...CLEAN, 'app/apps/server/.env': 'A=1' }, { 'app/apps/server/.wh..env': '' }]));
  assert.equal(status, 1);
  assert.match(output, /layer 1 of 2: app\/apps\/server\/.env: an env file/);
});

test('a key is found in a package, in our own files and in the settings, and is not shown', () => {
  for (const kind of ['oat01', 'usr']) {
    const token = `sk-ant-${kind}-${'Ab3_'.repeat(20)}`;
    for (const layout of [
      image([CLEAN, { 'app/node_modules/x/index.js': token }]),
      image([CLEAN, { 'app/apps/web/a.ts': token }]),
      image([CLEAN, { 'app/apps/web/b.json': JSON.stringify({ text: `key:\n${token}` }) }]),
      image([CLEAN], { config: { Env: [`T=${token}`] } }),
    ]) {
      const { status, output } = scan(layout);
      assert.equal(status, 1);
      assert.match(output, /a Claude key or token/);
      assert.ok(!output.includes(token));
    }
  }
});

test('a secret scan that did not run does not pass', () => {
  const { status, output } = scan(image([CLEAN]), { env: { XDG_CACHE_HOME: '/dev/null' } });
  assert.equal(status, 2, output);
  assert.match(output, /the secret scan did not run/);
});

test('the canary is found in any file', () => {
  const { status, output } = scan(image([CLEAN, { 'srv/notes': 'before canary-123 after' }]), { env: { IMAGE_SCAN_CANARY: 'canary-123' } });
  assert.equal(status, 1);
  assert.match(output, /srv\/notes: the canary/);
});

test('private words report, and fail with --strict; a company word is not shown', () => {
  const layout = image([{ ...CLEAN, 'app/apps/web/b.ts': '// on acme-secret-host\n', 'app/apps/web/.next/server/c.js': 'vercel' }]);
  const loose = scan(layout);
  assert.equal(loose.status, 0, loose.output);
  assert.match(loose.output, /Private data: 1 findings in 1 files/);
  assert.ok(!loose.output.includes('acme-secret-host'));
  assert.equal(scan(layout, { strict: true }).status, 1);
});

test('a company word in what Next builds fails with --strict', () => {
  assert.equal(scan(image([{ ...CLEAN, 'app/apps/web/.next/server/c.js': 'x="acme-secret-host"' }]), { strict: true }).status, 1);
});

test('in what Next builds, encoded data is read by what it says, not by its letters', () => {
  const env = { MADISON_PRIVATE_WORDS: join(root, 'short.txt') };
  writeFileSync(env.MADISON_PRIVATE_WORDS, '[company]\n\\bacme\\b\n');
  const built = (code) => image([{ ...CLEAN, 'app/apps/web/.next/static/c.js': `x="${code}"` }]);
  // `+Acme+` in the middle of the code of some program.
  const chance = `${'QUJD'.repeat(300)}+Acme+QU${'QUJD'.repeat(300)}`;
  assert.equal(scan(built(chance), { strict: true, env }).status, 0);
  assert.equal(scan(built('+Acme+'), { strict: true, env }).status, 1);
  const named = Buffer.from(`${'filler text, '.repeat(100)}made by acme`).toString('base64');
  assert.equal(scan(built(named), { strict: true, env }).status, 1);
});

test('--strict without the company words, a missing layer and a folder that is no image do not pass', () => {
  assert.equal(scan(image([CLEAN]), { strict: true, env: { MADISON_PRIVATE_WORDS: '' } }).status, 2);
  const broken = image([CLEAN]);
  const {
    manifests: [{ digest }],
  } = JSON.parse(readFileSync(join(broken, 'index.json'), 'utf8'));
  const { layers } = JSON.parse(readFileSync(join(broken, 'blobs/sha256', digest.slice(7)), 'utf8'));
  rmSync(join(broken, 'blobs/sha256', layers[0].digest.slice(7)));
  assert.equal(scan(broken).status, 2);
  assert.equal(scan(root).status, 2);
});

test('places that no image may have', () => {
  for (const path of [
    'app/.env.local',
    'app/packages/config/.env.schema.local',
    'app/packages/config/.env.x',
    'app/.env.schema.bak',
    'app/x/.git',
    'company/madison.yaml',
    'app/company/madison.yaml',
    'app/deploy/web.md',
    'app/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs',
    'app/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude',
    'usr/local/bin/claude',
    'opt/claude-code/claude',
    'root/.npm/_cacache/content-v2/sha512/ab',
    'data/claude/.credentials.json',
  ])
    assert.ok(badPlace(path, ['deploy']), path);
  for (const path of [
    'company',
    'app/node_modules/@anthropic-ai/sdk/index.js',
    'app/docker/agent-shell',
    'usr/share/deploy/x',
    'app/apps/web/environment.ts',
    'app/packages/config/.env.schema',
    'app/node_modules/@anthropic-ai/claude-agent-sdk',
  ])
    assert.equal(badPlace(path, ['deploy']), null, path);
});

test('which files are our own', () => {
  assert.equal(kindOf('app/apps/web/page.ts'), 'own');
  assert.equal(kindOf('app/apps/web/.next/server/a.js'), 'built');
  assert.equal(kindOf('app/node_modules/x/a.js'), null);
  assert.equal(kindOf('usr/lib/a'), null);
});
