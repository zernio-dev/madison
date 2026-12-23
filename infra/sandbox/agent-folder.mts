// Runs in the sandbox before each chat turn and job (infra/worker/src/brain-copy.ts › buildFolder), on the folder that holds the
// workspace's own brain at the agent's paths: Madison's defaults go under it, by the rules that self-hosted uses (apps/server/src:
// agent-paths.ts, agent-texts.ts, runtime/instructions.ts, which the image holds beside this file). Claude Code reads the folder by itself;
// Codex and Gemini get the same text as one file in their homes, which they always load.
//
//   node agent-folder.mts <folder> <home> <kind of run (RUN_KINDS)> <tools, comma separated> [<instructions file>...]
//
// Only files of the image and of this workspace are read. Nothing is printed: a failure is the exit code, and 3 says that HOME was emptied.

import { execFileSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_PATHS, BRAIN_PATHS, brainToAgent, visibleDefaults } from '../../apps/server/src/agent-paths.ts';
import { cloudNote, fitDefaults, RUN_KINDS } from '../../apps/server/src/agent-texts.ts';
import { fileInstructions } from '../../apps/server/src/runtime/instructions.ts';

const DEFAULTS = fileURLToPath(new URL('../../defaults', import.meta.url));

/** Every plain file under `dir/path`, relative to `dir`. A link counts as a file: a default never goes in its place. */
function filesUnder(dir: string, path: string): string[] {
  const st = lstatSync(join(dir, path), { throwIfNoEntry: false });
  if (!st) return [];
  if (!st.isDirectory()) return [path];
  return readdirSync(join(dir, path)).flatMap((name) => filesUnder(dir, `${path}/${name}`));
}

/**
 * What stays in a chat's HOME from one run to the next: the CLIs' own files of a conversation, which the chat needs to go on. Everything
 * else goes before each run: settings, instructions, skills, plugins, hooks, memory and shell files that one turn left there would steer
 * the next ones, and nobody published them. Claude Code and the Gemini CLI both keep a `memory` folder
 * among their conversations: it goes too.
 */
const KEPT_FOLDERS = [
  /^\.claude(?:\/projects(?:\/[^/]+(?:\/(?!memory(?:\/|$)).+)?)?)?$/,
  // By year, month and day: a file in the place of one of them would stop every new conversation.
  /^\.codex(?:\/sessions(?:\/\d{4}(?:\/\d{2}){0,2})?)?$/,
  /^\.gemini(?:\/tmp(?:\/[^/]+(?:\/chats(?:\/.+)?)?)?)?$/,
];
const KEPT_FILES = [
  /^\.claude\/projects\/[^/]+\/(?!memory\/).+$/,
  /^\.codex\/sessions\/\d{4}\/\d{2}\/\d{2}\/[^/]+$/,
  // `.project_root` is how the CLI finds the folder of its project again.
  /^\.gemini\/tmp\/[^/]+\/(?:chats\/.+|\.project_root)$/,
];

/**
 * Only real folders and files of the lists stay: a link is neither, at any level, and is never followed. Names are read as bytes: one that
 * is not UTF-8 is no CLI's, and could not be opened again by its text.
 */
function cleanHome(dir: string, under = ''): void {
  const at = join(dir, under);
  for (const entry of readdirSync(at, { withFileTypes: true, encoding: 'buffer' })) {
    const name = entry.name.toString('utf8');
    const path = under ? `${under}/${name}` : name;
    const readable = Buffer.from(name).equals(entry.name);
    if (readable && entry.isDirectory() && KEPT_FOLDERS.some((kept) => kept.test(path))) cleanHome(dir, path);
    else if (!readable || !entry.isFile() || !KEPT_FILES.some((kept) => kept.test(path)))
      rmSync(Buffer.concat([Buffer.from(`${at}/`), entry.name]), { recursive: true, force: true });
  }
}

/** The exit code when all is done, and the HOME had to be emptied: the conversation in it is gone (brain-copy.ts › layDefaults). */
const HOME_EMPTIED = 3;

const [folder, home, kindName, toolList = '', ...instructionFiles] = process.argv.slice(2);
const kind = RUN_KINDS.find((name) => name === kindName);
if (!folder || !home || !kind) throw new Error(`usage: node agent-folder.mts <folder> <home> <${RUN_KINDS.join('|')}> <tools> [<file>...]`);
const tools = toolList.split(',').filter(Boolean);

const defaults = new Map(
  BRAIN_PATHS.flatMap((spec) => filesUnder(DEFAULTS, spec)).map((path) => [path, readFileSync(join(DEFAULTS, path), 'utf8')] as const),
);
const fitted = new Map([...fitDefaults(defaults, tools)].map(([path, text]) => [brainToAgent(path)!, text]));
const company = AGENT_PATHS.flatMap((spec) => filesUnder(folder, spec));
for (const path of visibleDefaults(company, fitted.keys())) {
  const target = join(folder, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, fitted.get(path)!);
  chmodSync(target, 0o666);
}

mkdirSync(home, { recursive: true });
try {
  cleanHome(home);
} catch {
  // A path that is too long for the calls above, for example. `find` goes folder by folder, so its paths have no such limit.
  execFileSync('find', [home, '-mindepth', '1', '-delete'], { stdio: 'ignore' });
  process.exitCode = HOME_EMPTIED;
}
for (const file of instructionFiles) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, fileInstructions(folder, cloudNote({ kind, tools })));
}
