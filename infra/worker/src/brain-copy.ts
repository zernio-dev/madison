// The agent's folder of a run, as a self-hosted chat or job gets it (apps/server/src/overlay.ts): the workspace's brain at
// the agent's paths, with Madison's defaults under it. And the edits of a chat in it. The sandbox's side, with no import of core (the
// object's tests run in Node; index.ts wires core's side, chat-staged.ts):
// - Before a run, the read-only R2 mount is copied to the CLIs' folder (WORK_DIR). A chat's own staged files go on top. Then a script of
//   the image lays the defaults under them, and writes the instructions of Codex and Gemini (infra/sandbox/agent-folder.mts).
// - After a chat's run, the folder's regular files are listed with their SHA-256 in the sandbox; only a changed file is read back.
//   Core stages each changed file of the four folders a chat may change in R2, outside the brain; nothing else is kept. A default
//   that the run did not change is no change; one that it changed becomes the company's own file.
// - A person approves in the chat (or in the set-up's Brain step): the app publishes the staged files through the brain
//   store, which refuses a file changed meanwhile, checks the storage caps and keeps the history for Undo. Or rejects them.
// The brain keeps skills in `skills/`, the agent sees them in `.claude/skills/`: the paths are mapped here, both ways.

import { AGENT_PATHS, agentToBrain, brainToAgent } from '../../../apps/server/src/agent-paths.ts';
import type { RunKind } from '../../../apps/server/src/agent-texts.ts';
import { BRAIN_DIR, FOLDER_SCRIPT, HOME_DIR, WORK_DIR } from './config.ts';
import type { ContainerLike, StagedBrain, StagedBrainFile } from './ports.ts';

/** The most bytes of one changed file read back; the store's own file cap refuses a bigger one at the publish too. */
const FILE_MAX = 10 * 1024 * 1024;
/** The most bytes of the copy's list of hashes (5,000 files of the longest paths). */
const LIST_MAX = 8 * 1024 * 1024;
/**
 * A file bigger than this is not hashed: it is listed as `big` (a brain file is at most the store's file cap, 25 MB by
 * default), so that a run that makes a huge file cannot keep the sandbox hashing it. It is never staged.
 */
const HASH_MAX = 25 * 1024 * 1024;
/** Seconds the sandbox gives the copy and the hash list (the object's own deadline, BRAIN_COPY_MS, is a little longer). */
const COPY_SECONDS = 150;
/** The mount gives one file in about 0.12 s, and a sandbox has a quarter of a CPU: this many programs copy this many files each. */
const COPIES_AT_ONCE = 8;
const FILES_PER_COPY = 2;
/** The most bytes of the sizes of the copied files, one line each: many more files than a brain has. */
const SIZES_MAX = 1024 * 1024;
/** Seconds the sandbox gives the script that lays the defaults (about 60 small files; Node starts slowly on a quarter of a CPU). */
const FOLDER_SECONDS = 60;
/** Seconds the sandbox gives the read of one file (a file swapped for a pipe would block it). */
const READ_SECONDS = 20;

type Ran = { code: number; out: Uint8Array };

export async function readUpTo(stream: ReadableStream<Uint8Array> | null | undefined, max: number): Promise<Uint8Array> {
  if (!stream) return new Uint8Array();
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    chunks.push(value);
    if (size > max) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  const out = new Uint8Array(Math.min(size, max + 1));
  let at = 0;
  for (const chunk of chunks) {
    const part = chunk.subarray(0, out.length - at);
    out.set(part, at);
    at += part.length;
    if (at >= out.length) break;
  }
  return out;
}

async function run(container: ContainerLike, argv: string[], opts: { stdin?: Uint8Array; max?: number } = {}): Promise<Ran> {
  const stdin = opts.stdin;
  const proc = await container.exec(argv, {
    ...(stdin
      ? {
          stdin: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(stdin);
              controller.close();
            },
          }),
        }
      : {}),
    stdout: opts.max === undefined ? 'ignore' : 'pipe',
    stderr: 'ignore',
  });
  const [out, code] = await Promise.all([opts.max === undefined ? new Uint8Array() : readUpTo(proc.stdout, opts.max), proc.exitCode]);
  return { code, out };
}

/**
 * The brain at the agent's paths in WORK_DIR, in place of what was there. `assets: 'link'`: the asset files are the read-only mount
 * itself, for a job (which changes nothing) and for a brain that is too big to copy in time; the agent's texts are always copied.
 * Gives how much it copied, for the log.
 */
export async function copyBrain(container: ContainerLike, assets: 'copy' | 'link' = 'copy'): Promise<{ files: number; bytes: number }> {
  const script = [
    'set -e',
    'from="$1"; to="$2"; many="$3"; each="$4"; assets="$5"; mkdir -p -- "$to/.claude"; cd -- "$to"',
    // `images`: those of an earlier message, maybe of another chat (cli.ts).
    'rm -rf -- CLAUDE.md knowledge assets .claude/skills images',
    // By the mount's own list: a read that fails ends the copy here. `[ -e ]` would say that the company has no such file.
    'names=$(ls -A -- "$from")',
    'has() { printf "%s\\n" "$names" | grep -qxF -- "$1"; }',
    `lists=$(mktemp -d); trap 'rm -rf -- "$lists"' EXIT; cd -- "$from"`,
    // `put <folder> <name>…`, the same tree as `cp -R` of each name: the folders first, then the files, several at a time. `find`, or one
    // `cp` of many, that fails ends the copy.
    'put() {',
    '  into="$1"; shift; for name; do shift; if has "$name"; then set -- "$@" "./$name"; fi; done',
    '  [ "$#" -gt 0 ] || return 0',
    '  find "$@" -type d -fprint0 "$lists/folders" -o -fprint0 "$lists/files"',
    '  (cd -- "$into" && xargs -0 -r mkdir -p -- < "$lists/folders")',
    '  xargs -0 -r -P "$many" -n "$each" cp -R --parents -t "$into" -- < "$lists/files"',
    '  (cd -- "$into" && chmod -R a+rwX -- "$@" && find "$@" -type f -printf "%s\\n")',
    '}',
    'if [ "$assets" = link ]; then',
    '  put "$to" CLAUDE.md knowledge; if has assets; then ln -s -- "$from/assets" "$to/assets"; fi',
    'else put "$to" CLAUDE.md knowledge assets; fi',
    'put "$to/.claude" skills',
  ].join('\n');
  // One limit for all of it, with every program that it starts: nothing still writes in the folder when it is built again.
  const limits = [String(COPIES_AT_ONCE), String(FILES_PER_COPY)];
  const argv = ['timeout', String(COPY_SECONDS), 'sh', '-c', script, 'sh', BRAIN_DIR, WORK_DIR, ...limits, assets];
  const { code, out } = await run(container, argv, { max: SIZES_MAX });
  if (code !== 0) throw new Error(`the brain copy failed (${code})`);
  const sizes = new TextDecoder().decode(out).split('\n').filter(Boolean);
  return { files: sizes.length, bytes: sizes.reduce((sum, size) => sum + Number(size), 0) };
}

/** The exit code of agent-folder.mts when it emptied HOME. */
const HOME_EMPTIED = 3;

/**
 * Madison's defaults under the brain in WORK_DIR, fitted to `tools` (Madison's own tools of this run), and the text of all of it in
 * `instructions` (the file that Codex or Gemini loads). HOME keeps only the CLI's conversation: no turn sets anything for the next. A run without it is a plain agent program, not Madison: so a failure ends the run.
 */
export async function layDefaults(
  container: ContainerLike,
  opts: { kind: RunKind; tools: readonly string[]; instructions: string | null; homeEmptied?: () => void },
): Promise<void> {
  const { code } = await run(container, [
    ...['timeout', String(FOLDER_SECONDS), 'node', FOLDER_SCRIPT, WORK_DIR, HOME_DIR, opts.kind, opts.tools.join(',')],
    ...(opts.instructions ? [opts.instructions] : []),
  ]);
  // HOME could not be cleaned file by file: it is empty now, and the rest is done.
  if (code === HOME_EMPTIED) return opts.homeEmptied?.();
  if (code !== 0) throw new Error(`Madison's instructions could not be laid in the sandbox (${code})`);
}

/** The chat's own staged files on top of the copy: the run goes on from where the chat left the brain. */
export async function overlayStaged(container: ContainerLike, staged: StagedBrain, signal?: AbortSignal): Promise<void> {
  for (const entry of staged.entries) {
    signal?.throwIfAborted();
    // The paths were checked when they were staged (chat-staged.ts); a path that leaves the folder is never written.
    if (entry.path.split('/').some((part) => part === '' || part === '.' || part === '..')) continue;
    const at = brainToAgent(entry.path);
    if (!at) continue;
    const path = `${WORK_DIR}/${at}`;
    if (entry.status === 'deleted') {
      await run(container, ['rm', '-f', '--', path]);
      continue;
    }
    const data = staged.files.get(entry.path);
    if (!data) continue;
    const { code } = await run(
      container,
      ['sh', '-c', 'mkdir -p -- "$1" && cat > "$2"', 'sh', path.slice(0, path.lastIndexOf('/')), path],
      {
        stdin: data,
      },
    );
    if (code !== 0) throw new Error(`a staged file could not be put back (${code})`);
  }
}

/**
 * The regular files of the four paths of the brain in WORK_DIR and their SHA-256, by their paths in the brain (a link, a folder or a device
 * is not a file of the brain); `big` for a file past HASH_MAX. The whole list must finish within COPY_SECONDS.
 */
export async function copyHashes(container: ContainerLike): Promise<Map<string, string>> {
  const list = AGENT_PATHS.map((path) => `./${path}`).join(' ');
  const script = [
    'cd -- "$1" || exit 1',
    `set -- "$2" "$3" "$4"; for p in ${list}; do if [ -e "$p" ] && [ ! -L "$p" ]; then set -- "$@" "$p"; fi; done`,
    'max="$1"; seconds="$2"; over="$3"; shift 3',
    '[ "$#" -gt 0 ] || exit 0',
    'timeout "$seconds" sh -c \'over="$1"; max="$2"; shift 2; find "$@" -type f -size -"$over"c -print0 | xargs -0 -r sha256sum -z -- && find "$@" -type f -size +"$max"c -printf "big  %p\\0"\' sh "$over" "$max" "$@"',
  ].join('\n');
  const { code, out } = await run(
    container,
    ['sh', '-c', script, 'sh', WORK_DIR, String(HASH_MAX), String(COPY_SECONDS), String(HASH_MAX + 1)],
    { max: LIST_MAX },
  );
  if (code !== 0) throw new Error(`the brain copy could not be listed (${code})`);
  if (out.length > LIST_MAX) throw new Error('the brain copy has too many files');
  const hashes = new Map<string, string>();
  for (const record of new TextDecoder().decode(out).split('\0')) {
    const m = /^([0-9a-f]{64}|big) [ *]\.\/(.+)$/s.exec(record);
    const path = m && agentToBrain(m[2]!);
    if (m && path) hashes.set(path, m[1]!);
  }
  return hashes;
}

/** One changed file of the copy, if it is still a regular file and no bigger than FILE_MAX; null otherwise. */
export async function readCopyFile(container: ContainerLike, path: string): Promise<Uint8Array | null> {
  const at = brainToAgent(path);
  if (!at) return null;
  const { code, out } = await run(
    container,
    ['sh', '-c', '[ -f "$1" ] && [ ! -L "$1" ] && exec timeout "$2" cat -- "$1"', 'sh', `${WORK_DIR}/${at}`, String(READ_SECONDS)],
    { max: FILE_MAX },
  );
  return code === 0 && out.length <= FILE_MAX ? out : null;
}

/** More than the paths of one message can be (MAX_MESSAGE). */
const NAMES_MAX = 512 * 1024;
/** Those of `paths` (of WORK_DIR, as the agent names them) that are files there now. */
export async function filesThere(container: ContainerLike, paths: string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  const script = 'cd "$1" && shift && for path; do [ -f "$path" ] && printf "%s\\n" "$path"; done; true';
  const { code, out } = await run(container, ['timeout', String(READ_SECONDS), 'sh', '-c', script, 'sh', WORK_DIR, ...paths], {
    max: NAMES_MAX,
  });
  if (code !== 0) throw new Error(`the files that a message names were not looked up (${code})`);
  return new Set(new TextDecoder().decode(out).split('\n').filter(Boolean));
}

/** The most bytes of one `session.staged` event's files, as JSON: the event is a row of the object's SQLite (2 MB at most). */
const CARD_BYTES_MAX = 1_900_000;
const NO_DIFF = '… (diff left out: this change is too big to show here)';
const jsonBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

/**
 * The files for the chat's card: every staged file (the card must show all that an Approve publishes), each with its diff
 * while the event stays under CARD_BYTES_MAX, and a note in place of the rest. The files without their diffs always fit:
 * at most 1000 paths of at most 800 bytes. The small diffs go first, so a big one takes no room from them.
 */
export function cardFiles(files: StagedBrainFile[]): StagedBrainFile[] {
  const short = files.map((file) => ({ ...file, diff: NO_DIFF }));
  let left = CARD_BYTES_MAX - jsonBytes(short);
  const sized = files.map((file, i) => ({ i, more: jsonBytes(file.diff) - jsonBytes(NO_DIFF) }));
  const whole = new Set<number>();
  for (const { i, more } of sized.toSorted((a, b) => a.more - b.more)) {
    if (more > left) break;
    left -= more;
    whole.add(i);
  }
  return files.map((file, i) => (whole.has(i) ? file : short[i]!));
}
