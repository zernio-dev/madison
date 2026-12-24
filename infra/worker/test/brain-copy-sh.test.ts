// The sandbox's commands for the agent's folder (brain-copy.ts), run for real by `sh` and `node` with GNU coreutils and findutils, as in the
// sandbox image (Debian): the brain's copy at the agent's paths, the staged files on top, Madison's defaults under them, the hash list
// (with `big` for a huge file, and no link), and the read of one file (never through a link). The folders of the sandbox are temporary
// folders here, and /opt/madison is made from the lines of the Dockerfile, so that a file missing in the image fails here.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Readable } from 'node:stream';
import { after, test } from 'node:test';
import { copyBrain, copyHashes, layDefaults, overlayStaged, readCopyFile } from '../src/brain-copy.ts';
import { CHAT_TOOLS } from '@madison/chat-tools';
import { BRAIN_DIR, HOME_DIR, WORK_DIR } from '../src/config.ts';
import { IMAGE_DIR, inTest, makeImage, REPO } from './image.ts';
import type { ContainerLike, ExecOptions, ProcessLike } from '../src/ports.ts';

const root = mkdtempSync(join(tmpdir(), 'madison-brain-copy-'));
after(() => rmSync(root, { recursive: true, force: true }));
const mount = join(root, 'mnt');
const folder = join(root, 'work');
const home = join(root, 'home');
const image = join(root, 'image');

makeImage(image);

/** A container whose commands run here, with the sandbox's two brain folders mapped to the temporary ones. */
const local = {
  running: true,
  async exec(argv: string[], options: ExecOptions = {}): Promise<ProcessLike> {
    const mapped = argv.map((arg) => inTest(arg, { [BRAIN_DIR]: mount, [IMAGE_DIR]: image, [HOME_DIR]: home, [WORK_DIR]: folder }));
    const child = spawn(mapped[0]!, mapped.slice(1), { stdio: ['pipe', options.stdout === 'pipe' ? 'pipe' : 'ignore', 'ignore'] });
    if (options.stdin) Readable.fromWeb(options.stdin as never).pipe(child.stdin!);
    else child.stdin!.end();
    return {
      pid: child.pid ?? 0,
      stdout: child.stdout ? (Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>) : null,
      stderr: null,
      exitCode: new Promise((resolve) => child.on('close', (code) => resolve(code ?? 1))),
      kill: () => child.kill(),
    };
  },
} as unknown as ContainerLike;

const sha = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

const text = (path: string) => readFileSync(join(folder, path), 'utf8');

test("the sandbox's brain commands, run by sh: copy, overlay, hash list and read", async () => {
  mkdirSync(join(mount, 'knowledge', 'sub'), { recursive: true });
  writeFileSync(join(mount, 'CLAUDE.md'), '# Acme\n');
  writeFileSync(join(mount, 'knowledge', 'a.md'), 'one\n');
  writeFileSync(join(mount, 'knowledge', 'sub', 'b.md'), 'b\n');
  writeFileSync(join(mount, 'knowledge', 'new\nline.md'), 'x');

  await copyBrain(local);
  assert.equal(readFileSync(join(folder, 'knowledge', 'a.md'), 'utf8'), 'one\n');
  assert.equal(statSync(join(folder, 'knowledge', 'a.md')).mode & 0o666, 0o666, 'writable for any user of the sandbox');

  await overlayStaged(local, {
    entries: [
      { path: 'knowledge/a.md', status: 'modified', base: 'e1' },
      { path: 'knowledge/sub/b.md', status: 'deleted', base: 'e2' },
      { path: 'skills/new/SKILL.md', status: 'added', base: null },
    ],
    files: new Map([
      ['knowledge/a.md', new TextEncoder().encode('mine\n')],
      ['skills/new/SKILL.md', new TextEncoder().encode('skill\n')],
    ]),
  });

  // A link and a huge (sparse) file in the copy, as a run could leave them.
  symlinkSync('/etc/hostname', join(folder, 'knowledge', 'link.md'));
  writeFileSync(join(folder, 'knowledge', 'huge.bin'), '');
  truncateSync(join(folder, 'knowledge', 'huge.bin'), 25 * 1024 * 1024 + 1);
  writeFileSync(join(folder, 'knowledge', 'edge.bin'), '');
  truncateSync(join(folder, 'knowledge', 'edge.bin'), 25 * 1024 * 1024);

  const hashes = await copyHashes(local);
  assert.deepEqual(Object.fromEntries([...hashes].filter(([path]) => path !== 'knowledge/edge.bin')), {
    'CLAUDE.md': sha('# Acme\n'),
    'knowledge/a.md': sha('mine\n'),
    'knowledge/new\nline.md': sha('x'),
    'skills/new/SKILL.md': sha('skill\n'),
    'knowledge/huge.bin': 'big',
  });
  assert.equal(hashes.get('knowledge/edge.bin')?.length, 64, 'a file of exactly the limit is hashed');

  assert.equal(new TextDecoder().decode((await readCopyFile(local, 'knowledge/a.md'))!), 'mine\n');
  assert.equal(await readCopyFile(local, 'knowledge/link.md'), null, 'never through a link');
  assert.equal(await readCopyFile(local, 'knowledge/sub/b.md'), null, 'a removed file');
});

test("the agent's folder: the company's files win, Madison's defaults go under them, and only a change of the run is a change", async () => {
  rmSync(mount, { recursive: true, force: true });
  mkdirSync(join(mount, 'knowledge'), { recursive: true });
  mkdirSync(join(mount, 'skills', 'weekly-review'), { recursive: true });
  mkdirSync(join(mount, 'assets', 'brand'), { recursive: true });
  writeFileSync(join(mount, 'CLAUDE.md'), '# Acme\n\n@knowledge/guidelines.md\n');
  writeFileSync(join(mount, 'skills', 'weekly-review', 'SKILL.md'), "---\nname: weekly-review\ndescription: Acme's own review.\n---\n");
  writeFileSync(join(mount, 'assets', 'brand', 'colors.md'), 'black\n');
  // A file of the company where Madison has a folder: the company's file stays.
  writeFileSync(join(mount, 'knowledge', 'platforms'), 'mine\n');
  const instructions = join(home, '.codex', 'AGENTS.md');

  await copyBrain(local);
  await layDefaults(local, { kind: 'chat', tools: CHAT_TOOLS, instructions });
  assert.equal(text('CLAUDE.md'), '# Acme\n\n@knowledge/guidelines.md\n');
  assert.match(text('.claude/skills/weekly-review/SKILL.md'), /Acme's own review/);
  assert.equal(text('knowledge/platforms'), 'mine\n');
  assert.match(text('knowledge/guidelines.md'), /Ad account changes are staged, never applied/);
  assert.match(text('.claude/skills/company-brain/SKILL.md'), /From the set-up \(nobody answers\)/);
  assert.match(text('.claude/skills/finding-triage/SKILL.md'), /^---\nname: finding-triage/);
  // It is about a tool that a cloud chat has.
  assert.ok(existsSync(join(folder, '.claude/skills/charts')));
  // What Codex and Gemini load: who they are, where they run, the skills, and the company's own text with Madison's rules.
  const loaded = readFileSync(instructions, 'utf8');
  for (const part of [
    'You are Madison',
    'You run in the cloud',
    '- company-brain: ',
    "- weekly-review: Acme's own review.",
    '# Acme',
    '# Guidelines',
  ])
    assert.ok(loaded.includes(part), part);
  assert.ok(loaded.includes('render_chart') && !loaded.includes('sync_codebase'));

  // A default that nobody touched is no change; one that the run changed is the company's from now on.
  const before = await copyHashes(local);
  assert.ok(before.has('knowledge/guidelines.md') && before.has('skills/company-brain/SKILL.md') && before.has('assets/brand/colors.md'));
  writeFileSync(join(folder, '.claude/skills/finding-triage/SKILL.md'), 'changed\n');
  const after = await copyHashes(local);
  assert.deepEqual(
    [...after].filter(([path, hash]) => before.get(path) !== hash).map(([path]) => path),
    ['skills/finding-triage/SKILL.md'],
  );
  assert.equal(new TextDecoder().decode((await readCopyFile(local, 'skills/finding-triage/SKILL.md'))!), 'changed\n');

  // A job: the assets are the mount itself, none of Madison's own tools, and the last chat's files are gone.
  await copyBrain(local, 'link');
  await layDefaults(local, { kind: 'job', tools: [], instructions });
  assert.ok(lstatSync(join(folder, 'assets')).isSymbolicLink());
  assert.equal(text('assets/brand/colors.md'), 'black\n');
  assert.match(text('.claude/skills/finding-triage/SKILL.md'), /^---\nname: finding-triage/);
  assert.match(readFileSync(instructions, 'utf8'), /This is a job: nothing that you write in a file is kept/);
});

test('HOME keeps the conversations and nothing else: no chat leaves instructions, settings or a link for the next', async () => {
  rmSync(home, { recursive: true, force: true });
  const put = (path: string) => {
    mkdirSync(join(home, path, '..'), { recursive: true });
    writeFileSync(join(home, path), 'left');
  };
  const kept = [
    '.claude/projects/-workspace/a.jsonl',
    '.codex/sessions/2026/12/21/r.jsonl',
    '.gemini/tmp/x/chats/s.json',
    '.gemini/tmp/x/.project_root',
  ];
  const gone = [
    ...[
      '.bashrc',
      '.claude.json',
      '.claude/settings.json',
      '.claude/CLAUDE.md',
      '.claude/skills/x/SKILL.md',
      '.claude/projects/-workspace/memory/MEMORY.md',
    ],
    ...['.gemini/tmp/x/memory/MEMORY.md', '.gemini/tmp/x/GEMINI.md', '.gemini/projects.json'],
    ...['.codex/AGENTS.override.md', '.codex/config.toml', '.gemini/extensions/x/gemini-extension.json', '.gemini/skills/x/SKILL.md'],
  ];
  for (const path of [...kept, ...gone]) put(path);
  const outside = join(root, 'outside.md');
  writeFileSync(outside, 'mine');
  symlinkSync(outside, join(home, '.codex/AGENTS.md'));
  // Links among the conversations: to itself, and to a folder whose `memory` must not go.
  mkdirSync(join(root, 'elsewhere', 'memory'), { recursive: true });
  symlinkSync('loop', join(home, '.claude/projects/loop'));
  symlinkSync(join(root, 'elsewhere'), join(home, '.claude/projects/link'));
  symlinkSync(join(root, 'elsewhere'), join(home, '.gemini/tmp/x/chats/link'));
  mkdirSync(mount, { recursive: true });
  await copyBrain(local);
  await layDefaults(local, { kind: 'chat', tools: CHAT_TOOLS, instructions: join(home, '.codex/AGENTS.md') });
  for (const path of kept) assert.equal(readFileSync(join(home, path), 'utf8'), 'left', path);
  for (const path of gone) assert.ok(!existsSync(join(home, path)), path);
  for (const path of ['.claude/projects/loop', '.claude/projects/link', '.gemini/tmp/x/chats/link'])
    assert.equal(lstatSync(join(home, path), { throwIfNoEntry: false }), undefined, path);
  assert.ok(existsSync(join(root, 'elsewhere', 'memory')));
  // Written as a new file, not through the link.
  assert.equal(readFileSync(outside, 'utf8'), 'mine');
  assert.match(readFileSync(join(home, '.codex/AGENTS.md'), 'utf8'), /^You are Madison/);
});

test('a file in HOME where a CLI has its folder does not stop the chats', async () => {
  rmSync(home, { recursive: true, force: true });
  mkdirSync(home);
  for (const name of ['.codex', '.claude', '.gemini']) writeFileSync(join(home, name), 'a file');
  await copyBrain(local);
  await layDefaults(local, { kind: 'chat', tools: CHAT_TOOLS, instructions: join(home, '.codex/AGENTS.md') });
  assert.match(readFileSync(join(home, '.codex/AGENTS.md'), 'utf8'), /^You are Madison/);
  assert.ok(!existsSync(join(home, '.claude')));
});

test('names in HOME that no CLI writes do not stop the chats: not UTF-8, or a file in the place of a day of Codex', async () => {
  rmSync(home, { recursive: true, force: true });
  mkdirSync(join(home, '.claude/projects/-workspace'), { recursive: true });
  mkdirSync(join(home, '.codex/sessions/2025/12/21'), { recursive: true });
  writeFileSync(join(home, '.codex/sessions/2025/12/21/r.jsonl'), 'kept');
  writeFileSync(join(home, '.codex/sessions/2026'), 'a file');
  const odd = (base: string) => Buffer.concat([Buffer.from(`${join(home, base)}/`), Buffer.from([0x61, 0xff, 0xfe])]);
  mkdirSync(odd('.claude/projects'));
  writeFileSync(odd('.claude/projects/-workspace'), 'x');
  await copyBrain(local);
  await layDefaults(local, { kind: 'chat', tools: CHAT_TOOLS, instructions: join(home, '.codex/AGENTS.md') });
  assert.deepEqual(readdirSync(join(home, '.claude/projects')), ['-workspace']);
  assert.deepEqual(readdirSync(join(home, '.claude/projects/-workspace')), []);
  assert.deepEqual(readdirSync(join(home, '.codex/sessions')), ['2025']);
  assert.equal(readFileSync(join(home, '.codex/sessions/2025/12/21/r.jsonl'), 'utf8'), 'kept');
});

test('a path in HOME that is too long for one call empties HOME, and the run has its instructions', async () => {
  rmSync(home, { recursive: true, force: true });
  mkdirSync(join(home, '.claude/projects/-workspace'), { recursive: true });
  // Folder by folder, as a shell can make it: the whole path is over 4,096 bytes.
  const deep = "const fs = require('fs'); for (let i = 0; i < 30; i++) { fs.mkdirSync('d'.repeat(200)); process.chdir('d'.repeat(200)); }";
  execFileSync(process.execPath, ['-e', deep], { cwd: join(home, '.claude/projects/-workspace') });
  await copyBrain(local);
  let emptied = 0;
  const opts = { kind: 'chat' as const, tools: CHAT_TOOLS, instructions: join(home, '.codex/AGENTS.md'), homeEmptied: () => emptied++ };
  await layDefaults(local, opts);
  assert.equal(emptied, 1);
  assert.deepEqual(readdirSync(home), ['.codex']);
  assert.match(readFileSync(join(home, '.codex/AGENTS.md'), 'utf8'), /^You are Madison/);
  await layDefaults(local, opts);
  assert.equal(emptied, 1);
});

test('a brain that cannot be read is an error, never a company with no files', async () => {
  rmSync(mount, { recursive: true, force: true });
  await assert.rejects(copyBrain(local), /the brain copy failed/);
  mkdirSync(join(mount, 'knowledge'), { recursive: true });
  writeFileSync(join(mount, 'knowledge', 'a b.md'), 'x');
  await copyBrain(local);
  assert.deepEqual([...(await copyHashes(local)).keys()], ['knowledge/a b.md']);
});

test("a new workspace's empty brain gets the whole of Madison, and the templates of the company's files are in the image", async () => {
  rmSync(mount, { recursive: true, force: true });
  mkdirSync(mount, { recursive: true });
  await copyBrain(local);
  await layDefaults(local, { kind: 'chat', tools: CHAT_TOOLS, instructions: null });
  assert.match(text('CLAUDE.md'), /This is the default master prompt/);
  assert.ok(existsSync(join(image, 'examples/company/knowledge/business/company.md')));
  // Every skill of self-hosted.
  const skills = [...(await copyHashes(local)).keys()].flatMap((path) => /^skills\/([^/]+)\/SKILL\.md$/.exec(path)?.[1] ?? []);
  const all = readdirSync(join(REPO, 'defaults/skills'), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? [entry.name] : [],
  );
  assert.deepEqual(
    all.filter((name) => !skills.includes(name)),
    [],
  );
});

/** Every entry below a folder: its kind, its rights, where a link leads, and the content of a file. */
const treeOf = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      const { mode } = lstatSync(path);
      const what = entry.isSymbolicLink() ? readlinkSync(path) : entry.isFile() ? sha(readFileSync(path)) : 'folder';
      return `${relative(dir, path)} ${entry.isSymbolicLink() ? 'link' : (mode & 0o777).toString(8)} ${what}`;
    })
    .sort();

/** Runs `work` with a `cp` in front of the real one: the lines of a shell script. */
async function withCp(lines: string, work: () => Promise<void>): Promise<void> {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'cp'), `#!/bin/sh\n${lines}\nPATH="\${PATH#*:}" exec cp "$@"\n`);
  chmodSync(join(bin, 'cp'), 0o755);
  const before = process.env.PATH;
  process.env.PATH = `${bin}:${before}`;
  try {
    await work();
  } finally {
    process.env.PATH = before;
  }
}

function freshMount(): void {
  rmSync(mount, { recursive: true, force: true });
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(join(mount, 'knowledge'), { recursive: true });
}

test('the copy is the same tree as `cp -R`: odd names, empty folders, links, rights and an empty file', async () => {
  freshMount();
  for (const path of ['knowledge/-r/--help', 'knowledge/empty/also empty', 'skills/a b/sub', 'assets/new\nline']) {
    mkdirSync(join(mount, path), { recursive: true });
  }
  const files = ['CLAUDE.md', 'knowledge/-rf', 'knowledge/-r/--help/-n', 'knowledge/it\'s "so" $HOME `x` \\.md', 'knowledge/new\nline.md'];
  for (const path of [...files, 'knowledge/ü 日本.md', 'skills/a b/sub/SKILL.md', 'assets/new\nline/ .png', 'not-of-the-brain.md'])
    writeFileSync(join(mount, path), path);
  writeFileSync(join(mount, 'knowledge/nothing.md'), '');
  writeFileSync(join(mount, 'skills/run.sh'), 'x', { mode: 0o700 });
  writeFileSync(join(mount, 'knowledge/closed.md'), 'x', { mode: 0o400 });
  symlinkSync('closed.md', join(mount, 'knowledge/link.md'));
  symlinkSync('empty', join(mount, 'knowledge/link to a folder'));
  symlinkSync('nowhere', join(mount, 'knowledge/link to nothing'));

  const wanted = join(root, 'wanted');
  mkdirSync(join(wanted, '.claude'), { recursive: true });
  for (const [name, at] of Object.entries({ 'CLAUDE.md': '', knowledge: '', assets: '', skills: '.claude/' })) {
    execFileSync('cp', ['-R', '--', join(mount, name), join(wanted, `${at}${name}`)]);
    execFileSync('chmod', ['-R', 'a+rwX', '--', join(wanted, `${at}${name}`)]);
  }
  const copied = await copyBrain(local);
  assert.deepEqual(treeOf(folder), treeOf(wanted));
  assert.equal(copied.files, 11);
  // Again, over what is there: no folder inside the folder of before.
  assert.deepEqual(await copyBrain(local), copied);
  assert.deepEqual(treeOf(folder), treeOf(wanted));
});

test('the copy reads several files at a time, and never more than its number', async () => {
  freshMount();
  for (let i = 0; i < 40; i++) writeFileSync(join(mount, `knowledge/${i}.md`), 'x');
  const now = join(root, 'now');
  mkdirSync(now);
  await withCp(`touch ${now}/$$; ls ${now} | wc -l >> ${root}/counts; sleep 0.1; rm ${now}/$$`, async () => {
    assert.equal((await copyBrain(local)).files, 40);
  });
  const most = Math.max(...readFileSync(join(root, 'counts'), 'utf8').trim().split('\n').map(Number));
  assert.ok(most > 2 && most <= 8, `${most} at a time`);
});

test('one file of many that is not read ends the copy with an error', async () => {
  freshMount();
  for (let i = 0; i < 40; i++) writeFileSync(join(mount, `knowledge/${i}.md`), 'x');
  await withCp('case "$*" in *17.md*) exit 1;; esac', () => assert.rejects(copyBrain(local), /the brain copy failed/));
  // A folder that is not listed.
  mkdirSync(join(mount, 'knowledge/closed'), { mode: 0o000 });
  if (process.getuid?.() !== 0) await assert.rejects(copyBrain(local), /the brain copy failed/);
  chmodSync(join(mount, 'knowledge/closed'), 0o755);
  assert.equal((await copyBrain(local)).files, 40);
});

test('past the time limit no program of the copy writes any more', async () => {
  freshMount();
  for (let i = 0; i < 40; i++) writeFileSync(join(mount, `knowledge/${i}.md`), 'x');
  // The same command with a limit of one second.
  const short = {
    ...local,
    exec: (argv: string[], options?: ExecOptions) => local.exec(argv[0] === 'timeout' ? ['timeout', '1', ...argv.slice(2)] : argv, options),
  } as ContainerLike;
  await withCp('sleep 0.4', () => assert.rejects(copyBrain(short), /the brain copy failed \(124\)/));
  const left = treeOf(folder);
  assert.ok(left.length > 1 && left.length < 40);
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.deepEqual(treeOf(folder), left);
});
