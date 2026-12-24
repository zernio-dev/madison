import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const WORKFLOWS = join(ROOT, '.github/workflows');

/** The workflows that deploy or publish: every job of them counts. */
const WHOLE = /^(cloud-[\w-]+|release|publish-cli|public-export|landing-deploy)\.ya?ml$/;
/** Of another workflow, each job with an environment, a secret or a write right counts. */
const RIGHTS = /^ *["']?environment["']?:|\bsecrets\b|: *["']?write\b|write-all/m;

/**
 * What a step with this action needs. An action that is not here is red: read its action.yml first, because some load a cache when
 * nobody asks for one.
 */
const ACTIONS = {
  'actions/checkout': () => null,
  // From v5 on it can load one by itself, so there it has to say no.
  'actions/setup-node': (step) =>
    /^ +cache:/m.test(step) ||
    !(step.includes('@49933ea5288caeca8642d1e84afbd3f7d6820020') || /^ +package-manager-cache: false$/m.test(step))
      ? 'needs `package-manager-cache: false`, and no `cache`'
      : null,
  'actions/upload-artifact': () => null,
  // Without these inputs it reads only the files of its own run.
  'actions/download-artifact': (step) => (/^ +(run-id|github-token|repository):/m.test(step) ? 'reads the files of another run' : null),
  'docker/login-action': () => null,
  'docker/setup-buildx-action': (step) => (/^ +cache-binary: false$/m.test(step) ? null : 'needs `cache-binary: false`'),
};
const SETUP = './.github/actions/setup';
/** What a command can load from a cache of GitHub or from another run. */
const COMMANDS =
  /cache[-_]?(?:from|to)\b|type=gha|gh run download|gh cache|\/artifacts\/[^\s"']+\/zip|ACTIONS_CACHE_URL|ACTIONS_RESULTS_URL/;

/** Without comments, also those behind a word. */
const withoutComments = (text) => text.replace(/^ *#.*\n/gm, '').replace(/ +#[^\n"']*$/gm, '');
/** How often a text says `uses`, in any form of YAML: each one must be read below, or the text is red. */
const saysUses = (text) => (text.match(/\buses["']? *:/g) ?? []).length;
const usesOf = (step) => /^ *(?:- )?uses: ["']?([^\s"'#]+)/m.exec(step)?.[1];

/** The parts of a list of steps, each with its own lines. */
function stepsOf(text) {
  const start = /^ *steps:\n/m.exec(text);
  if (!start) return [];
  const list = text.slice(start.index + start[0].length);
  const indent = /^( *)- /.exec(list)?.[1];
  return indent === undefined ? [] : list.split(new RegExp(`^(?=${indent}- )`, 'm')).filter(Boolean);
}

/** The jobs of a workflow: `[name, text]`. */
const jobsOf = (text) =>
  text
    .slice(text.indexOf('\njobs:\n') + 7)
    .split(/^ {2}(?=[\w-]+:\n)/m)
    .filter((job) => job.trim())
    .map((job) => [job.slice(0, job.indexOf(':')), job]);

function wrongStep(step) {
  const uses = usesOf(step);
  if (!uses) return COMMANDS.test(step) ? [`a command loads a cache or a file of another run: ${COMMANDS.exec(step)[0]}`] : [];
  // With no install the setup has no cache either.
  if (uses === SETUP) return /^ +(?:cache|install): "false"$/m.test(step) ? [] : [`${SETUP} needs \`cache: "false"\``];
  if (uses.startsWith('./')) return wrongSteps(readFileSync(join(ROOT, uses, 'action.yml'), 'utf8')).map((what) => `${uses}: ${what}`);
  const name = uses.split('@')[0];
  if (!(name in ACTIONS)) return [`${name}: is it known if it loads a cache? Add it to ACTIONS in .github/ci/no-cache.test.mjs`];
  const what = ACTIONS[name](step);
  return what ? [`${name} ${what}`] : [];
}

/** What is wrong with a job, or with an action of this repository. What this cannot read is wrong too. */
function wrongSteps(text) {
  const lines = withoutComments(text);
  const steps = stepsOf(lines);
  if (steps.length === 0) {
    // A workflow that is called is read by itself, when it is one of WHOLE.
    const called = /^ {4}uses: \.\/\.github\/workflows\/(\S+)$/m.exec(lines)?.[1];
    return called && WHOLE.test(called) ? [] : ['it has no steps that this test can read'];
  }
  const read = steps.filter(usesOf).length;
  const said = saysUses(lines);
  return [...(said === read ? [] : [`it says \`uses\` ${said} times, and this test can read ${read}`]), ...steps.flatMap(wrongStep)];
}

function wrongIn(file, text) {
  const lines = withoutComments(text);
  // A right or a secret above the jobs is one of every job.
  const every = WHOLE.test(file) || RIGHTS.test(lines.slice(0, lines.indexOf('\njobs:\n')));
  return jobsOf(lines).flatMap(([name, job]) =>
    every || RIGHTS.test(job) ? wrongSteps(job).map((what) => `${file}, ${name}: ${what}`) : [],
  );
}

const read = (file) => readFileSync(join(WORKFLOWS, file), 'utf8');

test('a job that deploys or publishes loads no cache, and no file of another run', () => {
  const files = readdirSync(WORKFLOWS).filter((file) => /\.ya?ml$/.test(file));
  for (const file of [
    'cloud-deploy.yml',
    'cloud-db-setup.yml',
    'cloud-stop.yml',
    'cloud-token-check.yml',
    'release.yml',
    'publish-cli.yml',
  ])
    assert.ok(files.includes(file), file);
  assert.deepEqual(
    files.flatMap((file) => wrongIn(file, read(file))),
    [],
  );
});

test('the setup action loads a cache only when its input says "true", and nothing else in it does', () => {
  const steps = stepsOf(withoutComments(readFileSync(join(ROOT, '.github/actions/setup/action.yml'), 'utf8')));
  const cached = steps.filter((step) => /cache/i.test(step));
  assert.equal(cached.length, 1);
  assert.deepEqual(cached[0].match(/^ +.*cache.*$/gim), [
    "        cache: ${{ inputs.install == 'true' && inputs.cache == 'true' && 'pnpm' || '' }}",
  ]);
  assert.deepEqual(steps.map((step) => /uses: ([^@\s]+)/.exec(step)?.[1]).filter(Boolean), ['pnpm/action-setup', 'actions/setup-node']);
});

test('each way to load one is found, in every job of these workflows', () => {
  const deploy = read('cloud-deploy.yml');
  const off = '        with:\n          cache: "false"\n';
  assert.equal(deploy.split(off).length, 3);
  for (const at of [deploy.indexOf(off), deploy.lastIndexOf(off)])
    assert.equal(wrongIn('cloud-deploy.yml', deploy.slice(0, at) + deploy.slice(at + off.length)).length, 1);
  assert.equal(wrongIn('cloud-deploy.yml', deploy.replaceAll(off, off.replace('false', 'true'))).length, 2);

  const release = read('release.yml');
  for (const line of ['          cache-binary: false\n', '          package-manager-cache: false\n'])
    assert.equal(wrongIn('release.yml', release.replaceAll(line, '')).length, 3, line);
});

const job = (step, more = '') => `\njobs:\n  one:\n    runs-on: x\n${more}    steps:\n${step}`;
const CACHE = '      - uses: actions/cache@v5\n        with:\n          path: x\n';

test('a cache, a file of another run and a form that the test cannot read are red', () => {
  for (const step of [
    CACHE,
    '      - name: Get\n        uses: actions/cache/restore@v5\n',
    '      - uses: actions/download-artifact@v8\n        with:\n          run-id: 1\n',
    '      - uses: actions/setup-node@v7\n        with:\n          package-manager-cache: false\n          cache: npm\n',
    '      - run: docker buildx build --cache-from type=gha .\n',
    '      - run: docker buildx bake --set web.cache-from=type=registry,ref=x\n',
    '      - run: |\n          gh run download 1\n',
    `      - uses: ${SETUP}\n`,
    '      - { uses: actions/cache@v5 }\n',
    '      - "uses": actions/cache@v5\n',
    '      -   uses: actions/cache@v5\n',
  ])
    assert.equal(wrongIn('publish-cli.yml', job(step)).length, 1, step);
  assert.equal(wrongIn('publish-cli.yml', job(CACHE).replace('steps:\n', 'steps: # text\n')).length, 1);
  assert.equal(wrongIn('publish-cli.yml', job(CACHE).replace('steps:\n', '"steps":\n')).length, 1);
  assert.equal(wrongIn('publish-cli.yaml', job(CACHE)).length, 1);
  assert.deepEqual(wrongIn('publish-cli.yml', job(`      - uses: ${SETUP} # text\n        with:\n          cache: "false"\n`)), []);
});

test('a called workflow must be one that is read in full', () => {
  const calls = (name) => `\njobs:\n  one:\n    uses: ./.github/workflows/${name}\n    secrets: inherit\n`;
  assert.deepEqual(wrongIn('public-export.yml', calls('landing-deploy.yml')), []);
  assert.equal(wrongIn('public-export.yml', calls('other.yml')).length, 1);
  assert.equal(wrongIn('other.yml', '\njobs:\n  one:\n    uses: a/b/.github/workflows/c.yml@v1\n    secrets: inherit\n').length, 1);
});

test('a job of another workflow counts when it has an environment, a secret or a write right, also from above the jobs', () => {
  assert.deepEqual(wrongIn('other.yml', job(CACHE)), []);
  for (const more of [
    '    environment: production\n',
    '    env:\n      A: ${{ secrets.A }}\n',
    '    permissions:\n      packages: write\n',
    '    permissions: write-all\n',
  ])
    assert.equal(wrongIn('other.yml', job(CACHE, more)).length, 1, more);
  assert.equal(wrongIn('other.yml', `permissions:\n  packages: write\n${job(CACHE)}`).length, 1);
});
