import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AREAS, allAreas, areasFor, changedFiles, filesOf } from './areas.mjs';

const only = (files) =>
  Object.entries(areasFor(files))
    .filter(([, run]) => run)
    .map(([area]) => area)
    .sort();

test('a change to the docs runs no area', () => {
  assert.deepEqual(only(['docs/internals/brain-store.md', 'docs/releases/x.md', 'knowledge/x.md']), []);
});

test('a change in one app runs that app', () => {
  assert.deepEqual(only(['apps/web/src/page.tsx']), ['config', 'web']);
  assert.deepEqual(only(['apps/scheduler/src/a.ts']), ['config', 'scheduler']);
  assert.deepEqual(only(['apps/server/src/a.ts']), ['config', 'server']);
  assert.deepEqual(only(['apps/cli/bin/x.mjs']), ['cli', 'config']);
  assert.deepEqual(only(['apps/landing/app/page.tsx']), ['config', 'landing']);
  assert.deepEqual(only(['infra/worker/src/a.ts']), ['cloud']);
});

test('the guard files that the cloud Worker bundles run the cloud tests too', () => {
  assert.deepEqual(only(['apps/server/src/zernio-guard.ts']), ['cloud', 'config', 'server']);
  assert.deepEqual(only(['apps/server/src/runtime/job-answer.ts']), ['cloud', 'config', 'server']);
  assert.deepEqual(only(['apps/server/src/mcp-proxy.ts']), ['config', 'server']);
});

// infra/worker/test/imports.test.ts lists the files that the Worker's bundle takes from the agent service, and fails when the list is wrong.
test('every file of the agent service that the cloud Worker bundles runs the cloud tests', async () => {
  const { readFileSync } = await import('node:fs');
  const text = readFileSync(new URL('../../infra/worker/test/imports.test.ts', import.meta.url), 'utf8');
  const files = [...text.matchAll(/^\s+'(apps\/server\/src\/[^']+)',$/gm)].map((match) => match[1]);
  assert.ok(files.length > 5, files.join(' '));
  for (const file of files) assert.equal(areasFor([file]).cloud, true, file);
});

test('a change in packages/ runs every area that imports it', () => {
  assert.deepEqual(only(['packages/core/src/a.ts']), ['cloud', 'config', 'core', 'scheduler', 'server', 'web']);
  assert.deepEqual(only(['packages/config/src/a.ts']), ['cloud', 'config', 'core', 'scheduler', 'server', 'web']);
  // The job prompts: their own tests, and the agent service and the scheduler that build them.
  assert.deepEqual(only(['packages/jobs/src/index.ts']), ['cloud', 'core', 'jobs', 'scheduler', 'server', 'web']);
  assert.deepEqual(only(['packages/chat-tools/src/index.ts']), ['chat-tools', 'cloud', 'core', 'scheduler', 'server', 'web']);
  assert.deepEqual(only(['packages/errors/src/index.ts']), ['cloud', 'core', 'errors', 'scheduler', 'server', 'web']);
});

test('single files that a test reads count, and a name that only starts the same does not', () => {
  assert.equal(areasFor(['apps/server/src/asset-file.ts']).core, true);
  assert.equal(areasFor(['apps/server/src/asset-file.test.ts']).core, false);
  assert.equal(areasFor(['scripts/setup.test.mjs']).config, false);
  assert.equal(areasFor(['scripts/setup']).cli, true);
  assert.deepEqual(only(['.github/workflows/publish-cli.yml']), ['cli']);
});

test('a file outside apps/server that the server tests read runs them', () => {
  for (const file of [
    'defaults/skills/company-brain/SKILL.md',
    'examples/company/madison.yaml',
    '.github/fake-model/codex',
    'infra/docker/codex.json',
    'infra/docker/gemini-cli.json',
    'infra/docker/claude-code.json',
    'infra/sandbox/get-claude-code.mjs',
    '.claude/settings.json',
    'scripts/check-brain.mjs',
    'docs/user/self-hosting.md',
    'README.md',
    'apps/web/components/Button.tsx',
  ]) {
    assert.equal(areasFor([file]).server, true, file);
  }
});

// The cli tests copy release files from the checkout (makeArchive in helpers.mjs), and the install e2e reads more by `join(REPO, ...)`.
// Each of them must run the cli area, or a push that changes only that file does not test the launcher.
test('a file outside apps/cli that the cli tests copy or read runs them', async () => {
  const { readFileSync, statSync } = await import('node:fs');
  const repo = new URL('../../', import.meta.url);
  const read = (path) => readFileSync(new URL(path, repo), 'utf8');
  const copyList = read('apps/cli/test/helpers.mjs').match(/for \(const path of \[([^\]]*)\]\)/);
  assert.ok(copyList, 'the copy list of makeArchive in apps/cli/test/helpers.mjs');
  const paths = [...copyList[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
  for (const match of read('apps/cli/e2e/agent-install.mjs').matchAll(/join\(REPO, '([^']+)'\)/g)) paths.push(match[1]);
  assert.ok(paths.includes('docs/user') && paths.includes('.github/compose-check/compose.yaml'), paths.join(' '));
  for (const path of paths) {
    const file = statSync(new URL(path, repo)).isDirectory() ? `${path}/x` : path;
    assert.equal(areasFor([file]).cli, true, file);
  }
});

test('a change to ci.yml or to the CI files runs every area', () => {
  for (const file of ['.github/workflows/ci.yml', '.github/ci/areas.mjs', '.github/actions/setup/action.yml']) {
    assert.deepEqual(areasFor([file]), allAreas(), file);
  }
});

test('the cloud runs on its sandbox image and on the pins the image takes', () => {
  assert.deepEqual(only(['infra/sandbox/Dockerfile']), ['cloud']);
  assert.equal(areasFor(['infra/docker/claude-code.json']).cloud, true);
  assert.equal(areasFor(['infra/docker/codex.json']).cloud, true);
  assert.equal(areasFor(['.dockerignore']).cloud, true);
  assert.equal(areasFor(['Dockerfile']).cloud, false);
});

test('a change to the root package files runs every area that installs, and not cli', () => {
  for (const file of ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'package.json']) {
    assert.deepEqual(
      only([file]),
      ['chat-tools', 'cloud', 'config', 'core', 'errors', 'jobs', 'landing', 'scheduler', 'server', 'web'],
      file,
    );
  }
});

test('another workflow does not run the areas', () => {
  assert.deepEqual(only(['.github/workflows/e2e.yml', '.github/workflows/setup.yml']), []);
});

test('the range of a start by hand or of a new branch is not known', () => {
  assert.equal(changedFiles({ event: 'workflow_dispatch', before: '', sha: 'a' }), null);
  assert.equal(changedFiles({ event: 'push', before: '0'.repeat(40), sha: 'a' }), null);
  assert.equal(changedFiles({ event: 'push', before: '', sha: 'a' }), null);
  assert.equal(changedFiles({ event: 'push', before: 'deadbeef'.repeat(5), sha: 'HEAD' }), null);
});

test('every area has a pattern', () => {
  for (const [area, patterns] of Object.entries(AREAS)) assert.ok(patterns.length > 0, area);
});

// ci.yml names the areas and the jobs by hand: a new area or job that is not in all the places would be skipped without an error.
test('ci.yml: the outputs of `changes` are the areas, and `check` needs every other job', async () => {
  const { readFileSync } = await import('node:fs');
  const text = readFileSync(new URL('../workflows/ci.yml', import.meta.url), 'utf8');
  const outputs = [...text.matchAll(/^ {6}([\w-]+): \$\{\{ steps\.areas\.outputs\.\1 \}\}$/gm)].map((match) => match[1]);
  assert.deepEqual(outputs.sort(), Object.keys(AREAS).sort());
  const jobs = [...text.slice(text.indexOf('\njobs:')).matchAll(/^ {2}([\w-]+):$/gm)].map((match) => match[1]);
  // The list of `check`, on one line or, once it is longer than a line, one name a line.
  const needs = text
    .match(/^ {4}needs:\s*\[([^\]]*)\]/m)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  assert.deepEqual(needs.sort(), jobs.filter((job) => job !== 'check').sort());
});

test('a job has the files of its area, and the files that run every area', () => {
  const files = filesOf('landing');
  for (const file of ['/apps/landing/', '/package.json', '/pnpm-lock.yaml', '/.github/ci/', '/.github/workflows/ci.yml'])
    assert.ok(files.includes(file), file);
  assert.equal(files.includes('/packages/'), false);
  assert.throws(() => filesOf('no-area'), /no area/);
});

test('--only leaves the files of the area in the checkout, git shows no change, and what the install made stays', async () => {
  const { execFileSync } = await import('node:child_process');
  const { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const dir = mkdtempSync(join(tmpdir(), 'areas-only-'));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, encoding: 'utf8' });
  try {
    for (const file of ['apps/landing/a.ts', 'apps/web/b.ts', 'packages/core/c.ts', 'package.json', '.gitignore', '.github/ci/areas.mjs']) {
      mkdirSync(join(dir, file, '..'), { recursive: true });
      writeFileSync(join(dir, file), file === '.gitignore' ? 'node_modules/\n' : 'x\n');
    }
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'a');
    mkdirSync(join(dir, 'node_modules'));
    writeFileSync(join(dir, 'node_modules/d.js'), 'x\n');
    execFileSync(process.execPath, [fileURLToPath(new URL('areas.mjs', import.meta.url)), '--only', 'landing'], { cwd: dir });
    const there = ['apps/landing/a.ts', 'package.json', '.github/ci/areas.mjs', 'node_modules/d.js', 'apps/web/b.ts', 'packages/core/c.ts'];
    assert.deepEqual(
      there.map((file) => existsSync(join(dir, file))),
      [true, true, true, true, false, false],
    );
    assert.equal(git('status', '--porcelain', '--untracked-files=no'), '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A job that keeps every file proves nothing about its list, and a job that does not count its tests can lose them.
test('ci.yml: the job of each area keeps only the files of its area, and counts its tests', async () => {
  const { readFileSync } = await import('node:fs');
  const text = readFileSync(new URL('../workflows/ci.yml', import.meta.url), 'utf8');
  for (const area of Object.keys(AREAS)) {
    const from = text.indexOf(`\n  ${area}:\n`);
    const next = /\n {2}[\w-]+:\n/g;
    next.lastIndex = from + area.length + 4;
    const job = text.slice(from, next.exec(text).index);
    assert.ok(job.includes(`\n          area: ${area}\n`), `${area}: area`);
    assert.ok(
      new RegExp(`/${area === 'web' ? 'test-parts' : 'count-tests'}\\.mjs"? ${area} `).test(job),
      `${area}: does not count its tests`,
    );
  }
});
