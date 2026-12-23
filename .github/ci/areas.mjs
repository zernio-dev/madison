// Maps the files of a push to the areas that ci.yml tests (the `changes` job). A path ending in / is a folder, any other
// path is one file.
//
// Usage in ci.yml: `node .github/ci/areas.mjs`, with EVENT (the event name), BEFORE and SHA (the push range) in the
// environment. It writes `<area>=true|false` lines to $GITHUB_OUTPUT. Everything runs when the range is not known:
// a start by hand, a new branch, a commit that the clone does not have, or a diff that fails.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// A change to ci.yml, to this folder or to the setup action runs every area.
const CI_FILES = ['.github/workflows/ci.yml', '.github/ci/', '.github/actions/setup/'];
// A change to the root package files runs every area that installs the root workspace (not cli: OWN_INSTALL below).
const ROOT_FILES = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'];

export const AREAS = {
  // The web app and the code that it imports.
  // The SQL of scripts/new-owner runs on the real tables in local-zernio-login.test.ts.
  web: ['apps/web/', 'packages/', 'scripts/new-owner.sql', 'apps/server/src/agent-paths.ts'],
  // packages/core, plus the server file that its tests compare with (asset-files.test.ts) and the one that its Brain map imports.
  core: ['packages/', 'apps/server/src/asset-file.ts', 'apps/server/src/agent-paths.ts'],
  // The type check and the tests of the agent service, with the files outside apps/server that its tests read: the shipped
  // defaults and the example company, the fake of Codex and the pin it takes its version from, the pins of the three CLIs and what gets them, the
  // Claude settings, the brain check, and the docs and web texts that docs-claims.test.ts holds to the code. (That test also
  // checks that the paths named in docs/internals/building-on-zernio.md exist: a rename elsewhere is caught by a full run, as a pull
  // request does.)
  server: [
    'scripts/checks/test-temp.mjs',
    'apps/server/',
    'packages/',
    'defaults/',
    'examples/company/',
    '.github/fake-model/',
    'infra/docker/codex.json',
    'infra/docker/gemini-cli.json',
    'infra/docker/claude-code.json',
    'infra/docker/get-codex.mjs',
    'infra/docker/get-gemini-cli.mjs',
    'infra/sandbox/get-claude-code.mjs',
    '.claude/settings.json',
    'scripts/check-brain.mjs',
    'scripts/setup',
    'docs/internals/building-on-zernio.md',
    'docs/internals/agent-api.md',
    'docs/user/self-hosting.md',
    'README.md',
    'AGENTS.md',
    'apps/web/app/',
    'apps/web/components/',
  ],
  scheduler: ['apps/scheduler/', 'packages/'],
  // The landing page: a static site that imports nothing from the other workspaces.
  landing: ['apps/landing/'],
  // The cloud Worker (MADISON_MODE=cloud), with what it bundles (infra/worker/test/imports.test.ts): the core's limits, brain
  // mount and database, and the guard files of the agent service. And its sandbox image (infra/sandbox), with what the image
  // takes from the repository root (infra/worker/test/sandbox-image.test.ts): the pins of the CLIs, the licenses, .dockerignore.
  cloud: [
    'infra/README.md',
    'infra/worker/',
    'infra/sandbox/',
    'infra/docker/claude-code.json',
    'infra/docker/codex.json',
    'infra/docker/gemini-cli.json',
    'infra/docker/get-codex.mjs',
    'infra/docker/get-gemini-cli.mjs',
    'LICENSE',
    'NOTICE',
    'THIRD_PARTY_NOTICES.md',
    '.dockerignore',
    'defaults/',
    'examples/company/',
    'packages/',
    'apps/server/src/ad-changes-v2.ts',
    'apps/server/src/ad-changes.ts',
    'apps/server/src/agent-paths.ts',
    'apps/server/src/agent-texts.ts',
    'apps/server/src/always-loaded.ts',
    'apps/server/src/mcp-message.ts',
    'apps/server/src/runtime/gemini-base.ts',
    'apps/server/src/runtime/instructions.ts',
    'apps/server/src/runtime/job-answer.ts',
    'apps/server/src/web-page.ts',
    'apps/server/src/zernio-guard.ts',
    'apps/server/src/zernio-stageable-tools.ts',
    'apps/server/src/zernio-v1-tools.ts',
    'apps/server/src/zernio-v2-operations.ts',
  ],
  // The task blocks and prompt frame of the agent jobs (@madison/jobs), which apps/server and the cloud share.
  jobs: ['packages/jobs/'],
  // Madison's own tools of a chat (@madison/chat-tools), which apps/server and the cloud Worker share.
  'chat-tools': ['packages/chat-tools/'],
  // What a person reads when something fails (@madison/errors), which every app and the cloud Worker share.
  errors: ['packages/errors/'],
  // The config tests read the code that uses the settings, the secrets of setup and the names in compose.yaml.
  config: [
    'packages/config/',
    'apps/',
    'packages/core/',
    'scripts/setup',
    'compose.yaml',
    '.env.example',
    '.gitignore',
    '.dockerignore',
    'Dockerfile',
  ],
  // The launcher (npx @zernio/madison) and the install of an agent, which runs compose with the fakes. publish-cli.yml publishes it.
  // The files of a release that the tests copy into their archive (makeArchive in apps/cli/test/helpers.mjs), then the fakes.
  cli: [
    'apps/cli/',
    '.github/workflows/publish-cli.yml',
    'compose.yaml',
    'scripts/setup',
    'scripts/backup',
    'scripts/restore',
    'scripts/backup-lib.sh',
    'scripts/backup_files.py',
    'scripts/new-owner',
    'scripts/new-owner.sql',
    '.env.example',
    'LICENSE',
    'NOTICE',
    'docs/user/',
    'examples/company/',
    'defaults/',
    '.github/compose-check/',
    '.github/fake-zernio/',
    '.github/fake-model/',
  ],
};

// The areas that do not install the root workspace: a change to the root package files does not run them.
const OWN_INSTALL = new Set(['cli']);

const matches = (file, pattern) => (pattern.endsWith('/') ? file.startsWith(pattern) : file === pattern);

/** @param {string[]} files changed paths, from the repository root. @returns {Record<string, boolean>} */
export function areasFor(files) {
  const ci = files.some((file) => CI_FILES.some((pattern) => matches(file, pattern)));
  const root = files.some((file) => ROOT_FILES.some((pattern) => matches(file, pattern)));
  return Object.fromEntries(
    Object.entries(AREAS).map(([area, patterns]) => [
      area,
      ci || (root && !OWN_INSTALL.has(area)) || files.some((file) => patterns.some((pattern) => matches(file, pattern))),
    ]),
  );
}

export const allAreas = () => Object.fromEntries(Object.keys(AREAS).map((area) => [area, true]));

/** The changed files of a push, or null when they cannot be known. */
export function changedFiles({ event, before, sha }) {
  if (event !== 'push' || !before || /^0+$/.test(before) || !sha) return null;
  try {
    const out = execFileSync('git', ['diff', '--name-only', '-z', '--no-renames', before, sha], { encoding: 'utf8' });
    // -z: a path with a special character is not quoted.
    return out.split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = changedFiles({ event: process.env.EVENT, before: process.env.BEFORE, sha: process.env.SHA });
  const areas = files === null ? allAreas() : areasFor(files);
  console.log(files === null ? 'Range not known: every area runs.' : `${files.length} changed files.`);
  const lines = Object.entries(areas).map(([area, run]) => `${area}=${run}`);
  console.log(lines.join('\n'));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
}
