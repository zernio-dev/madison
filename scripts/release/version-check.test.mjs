import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { check } from './version-check.mjs';

const here = import.meta.dirname;
const base = mkdtempSync(join(tmpdir(), 'version-check-'));
after(() => rmSync(base, { recursive: true, force: true }));

const template = readFileSync(join(here, '../../docs/releases/template.md'), 'utf8');
const untouched = template.replaceAll('X.Y.Z', '1.2.3');
// Filled in: every example line has other words. The numbers and the form stay.
const notes = untouched
  .replace('**Short name.** What', '**Pause.** What')
  .replace('**Name of a new screen.** What', '**Reports.** What')
  .replace('What the picture shows', 'The reports')
  .replace('the step, with its command. This line goes when there is no such step.', 'run `docker compose pull`.')
  .replace('- The first highlight, as one change.', '- Pause a check.')
  .replace('- The second highlight, as one change.', '- See the reports.')
  .replace('- Each other change, as one plain line.', '- Fix 3.')
  .replaceAll('- Change ', '- Fix ');
const good = {
  'compose.yaml':
    'image: ghcr.io/zernio-dev/madison-web:${MADISON_VERSION:-1.2.3}\nimage: ghcr.io/zernio-dev/madison-agent:${MADISON_VERSION:-1.2.3}\n',
  'apps/server/package.json': '{\n  "name": "x",\n  "version": "1.2.3",\n  "dependencies": { "y": "9.9.9" }\n}\n',
  'apps/server/src/guard.ts': "app = 'madison-agentd/1.2.3'\n",
  'packages/core/madison/version.ts': "export const MADISON_VERSION = '1.2.3';\n",
  'apps/server/test/agent-user.test.ts': "'madison-agentd/1.2.3'\n",
  'apps/server/test/shell-folders.test.ts': "'madison-agentd/1.2.3'\n",
  'README.md': 'git clone --branch v1.2.3 https://github.com/zernio-dev/madison\nDocker 28\n',
  'docs/user/self-hosting.md':
    'git clone --branch v1.2.3 x\nleave out `--branch v1.2.3`\n`git checkout v1.2.3`\ngit checkout v1.2.3 &&\nversion=v0.1.0\n',
  'docs/releases/template.md': template,
  'docs/releases/v1.2.3.md': notes,
  'docs/releases/images/v1.2.3/new-screen.png': 'x',
};
let made = 0;
/** The problems of a checkout with these files in place of the good ones. A file that is null is not there. */
function problems(change = {}, wanted) {
  const root = join(base, String(made++));
  for (const [file, text] of Object.entries({ ...good, ...change })) {
    if (text === null) continue;
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return check(root, wanted).problems;
}
const inNotes = (from, to) => {
  assert.ok(notes.includes(from), from);
  return problems({ 'docs/releases/v1.2.3.md': notes.replace(from, to) });
};
const one = (list, text) => {
  assert.equal(list.length, 1, list.join('\n'));
  assert.match(list[0], text);
};

test('the template, filled in, passes; the tag and the number are the same release', () => {
  assert.deepEqual(problems(), []);
  assert.deepEqual(problems({}, 'v1.2.3'), []);
  assert.deepEqual(problems({}, '1.2.3'), []);
});

test('the number that starts the release is the one of compose.yaml', () => {
  one(problems({}, 'v1.2.4'), /the release is v1\.2\.4, and compose\.yaml starts 1\.2\.3/);
  one(problems({ 'compose.yaml': good['compose.yaml'].replace('1.2.3', '1.2.4') }), /one version/);
  one(problems({ 'compose.yaml': 'image: x\n' }), /not: none/);
});

test('an image with a number of its own does not follow the release', () => {
  const compose = good['compose.yaml'];
  one(
    problems({ 'compose.yaml': `${compose}image: ghcr.io/zernio-dev/madison-agent:1.2.2\n` }),
    /madison-agent:1\.2\.2, which does not follow/,
  );
  one(problems({ 'compose.yaml': `${compose}image: ghcr.io/zernio-dev/madison-web\n` }), /madison-web, which does not follow/);
});

test('the template with only its number filled in is not the notes of a release', () => {
  const found = problems({ 'docs/releases/v1.2.3.md': untouched });
  assert.equal(found.length, untouched.split('\n').filter((line) => /^- |^ {2}!|^\*\*You/.test(line)).length);
  for (const problem of found) assert.match(problem, /still the one of the template/);
  one(inNotes('- Fix 9.', '- Change 9.'), /still the one of the template: "- Change 9\."/);
});

test('each place that names another version is found', () => {
  for (const file of Object.keys(good).filter((name) => !/compose|releases/.test(name))) {
    const change = { [file]: good[file].replace('1.2.3', '1.2.2') };
    one(problems(change), new RegExp(`^${file.replaceAll('.', '\\.')} has 1\\.2\\.2, and compose\\.yaml starts 1\\.2\\.3$`));
    // A place that is gone is not a place that agrees.
    assert.match(problems({ [file]: '' })[0], /must name the version/);
  }
});

test('no notes, or notes with a part missing or in another order, stop the release', () => {
  one(problems({ 'docs/releases/v1.2.3.md': null }), /is missing: the release has no notes/);
  for (const [from, to] of [
    ['## How to update\n', '## Update\n'],
    ['<summary>Full changelog</summary>', '<summary>All</summary>'],
    ['<details>', '<details open>'],
    ['\n</details>\n', '\n</details>\n\nMore text.\n'],
  ])
    one(inNotes(from, to), /the parts must be, in this order/);
  assert.ok(inNotes('- **Pause.** What', 'What').length > 0);
  one(inNotes('npx @zernio/madison@latest update', 'npm update'), /must have the command/);
});

test('the numbers are the counted ones: the first line, the highlights and "Plus N more"', () => {
  one(inNotes('· 9 changes', '· 40 changes'), /has 9 lines, so the first line must be "\*\*v1\.2\.3\*\* · 9 changes"/);
  one(inNotes('**v1.2.3** ·', '**v1.2.2** ·'), /the first line must be/);
  one(inNotes('Plus 7 more fixes and improvements.', 'Plus 9 more fixes and improvements.'), /there must be "Plus 7 more/);
  one(inNotes('Plus 7 more fixes and improvements.\n\n', ''), /there must be "Plus 7 more/);
  assert.equal(inNotes('- Fix 9.\n', '').length, 2);
  one(inNotes('- Fix 9.', '- Fix 8.'), /a line twice/);
  one(inNotes('- Fix 9.', 'Fix 9.'), /not one change/);
});

test('one more change, no more change, and too many highlights', () => {
  const build = (highlights, changes, plus) =>
    problems({
      'docs/releases/v1.2.3.md': `**v1.2.3** · ${changes} ${changes === 1 ? 'change' : 'changes'}\n\n${Array.from({ length: highlights }, (_, i) => `- **Name ${i}.** Text.`).join('\n')}\n\n${plus ? `${plus}\n\n` : ''}## How to update\n\nnpx @zernio/madison@latest update\n\n<details>\n<summary>Full changelog</summary>\n\n${Array.from({ length: changes }, (_, i) => `- Fix ${i}.`).join('\n')}\n\n</details>\n`,
    });
  assert.deepEqual(build(1, 1), []);
  assert.deepEqual(build(1, 2, 'Plus 1 more fix or improvement.'), []);
  one(build(2, 2, 'Plus 0 more fixes and improvements.'), /every change is a highlight/);
  one(build(8, 9, 'Plus 1 more fix or improvement.'), /1 to 7 highlights, not 8/);
  one(build(3, 2), /3 highlights and only 2 changes/);
});

test('a picture is in the repository, small, with a text and the full address of the tag', () => {
  const file = 'docs/releases/images/v1.2.3/new-screen.png';
  one(problems({ [file]: null }), /new-screen\.png is missing/);
  one(problems({ [file]: 'x'.repeat(400 * 1024 + 1) }), /is over 400 kB/);
  one(inNotes('![The reports]', '![]'), /has no text/);
  one(inNotes(/https:\/\/raw[^)]*/.exec(notes)[0], 'images/v1.2.3/new-screen.png'), /needs the full address of the tag/);
  assert.match(inNotes('/madison/v1.2.3/docs/releases/images', '/madison/v1.2.2/docs/releases/images')[0], /needs the full address/);
});

test('a link to another version, and words that are not for the public, are found', () => {
  one(inNotes('blob/v1.2.3/docs/user', 'blob/v1.2.2/docs/user'), /is a link to another version/);
  for (const word of ['ZERNIO-12', 'CVE-2026-1', '@somebody', '<!-- a note -->'])
    one(inNotes('- Fix 9.', `- Fix 9 (${word}).`), /does not go in public notes/);
});

test('of zernio-dev, the notes name only the public repository and its images', () => {
  for (const name of ['other', 'madison-other', 'madison-web-other', 'madison2', 'madison.other', 'madison_other', 'other.git'])
    for (const text of [`zernio-dev/${name}`, `https://github.com/zernio-dev/${name}/pull/1`, `git@github.com:zernio-dev/${name}`])
      assert.ok(
        inNotes('- Fix 9.', `- Fix 9 (${text}).`).some((problem) => problem.includes(`"zernio-dev/${name}" does not go in public notes`)),
        text,
      );
  for (const name of ['madison', 'madison.git', 'madison-web:1.2.3', 'madison-agent']) {
    const text = `https://example.com/zernio-dev/${name}`;
    assert.deepEqual(inNotes('- Fix 9.', `- Fix 9: ${text}.`), [], text);
  }
});

test('as a program: the version on one line, or exit 1 with each problem', () => {
  const root = join(base, 'program');
  for (const [file, text] of Object.entries(good)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  const script = join(root, 'scripts/release/version-check.mjs');
  mkdirSync(dirname(script), { recursive: true });
  cpSync(join(here, 'version-check.mjs'), script);
  assert.equal(execFileSync(process.execPath, [script], { encoding: 'utf8' }), '1.2.3\n');
  const red = spawnSync(process.execPath, [script, 'v9.9.9'], { encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'true' } });
  assert.equal(red.status, 1);
  assert.equal(red.stdout, '');
  assert.match(red.stderr, /^::error::the release is v9\.9\.9/);
});
