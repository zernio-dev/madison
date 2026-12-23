// Tools for agent programs other than Claude Code (ZERNIO-4970). Such an agent runs with no shell and no file tools of
// its own, so Madison gives it these, on its madison server (madison-mcp.ts, through the MCP proxy):
//   - load_skill: a skill's SKILL.md (Claude Code has its Skill tool);
//   - read_file: a file of the brain, or the names in a folder of it;
//   - write_knowledge_file: a learning, in the chat's own workspace, staged like Claude's edits (staging.ts); a job
//     writes nothing.
// They reach only the stageable paths (CLAUDE.md, knowledge, assets, .claude/skills) of the scope's folder: a path is
// relative, NFC, has no `.` or `..`, no part that starts with `.git`, no control or format characters. A link on the way
// or at the end is refused. With an agent user each step runs as that user, or as the shell user that shares its workspaces
// (`scriptBrainFiles`, agent-user.ts agentRun), so the service never touches the agent's folder by path. A write puts a whole file in place with one rename: a staging read at the same
// time sees the old file or the new one, never none.

import { randomBytes } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import type { AgentRun } from './agent-workspaces.ts'
import type { ToolDefinition } from './madison-mcp.ts'
import { STAGEABLE } from './staging.ts'

const LOAD_SKILL = 'load_skill'
const READ_FILE = 'read_file'
const WRITE_KNOWLEDGE_FILE = 'write_knowledge_file'
/** The tools that only read: a job may call them too. */
export const HARNESS_READ_TOOLS: readonly string[] = [LOAD_SKILL, READ_FILE]
/** The tool that writes: never in plan mode, and never in a job. */
export const HARNESS_WRITE_TOOL = WRITE_KNOWLEDGE_FILE

/** One entry of a folder: `d` a folder, `f` a file, `l` a link (shown, never followed). */
export type BrainEntry = { type: 'd' | 'f' | 'l'; path: string }
export type BrainRead = { kind: 'file'; size: number; data: Buffer } | { kind: 'dir'; entries: BrainEntry[] } | null

/**
 * How the tools reach a folder. Each throws with a short reason (relative paths only) when a step is refused: a link,
 * a file where a folder must be, a folder where a file must be.
 */
export type BrainFiles = {
  /** A file (its size and at most `maxBytes` of it), a folder (at most `maxEntries` names, `depth` levels down), or null. */
  read(dir: string, path: string, opts: { maxBytes: number; depth: number; maxEntries: number }): Promise<BrainRead>
  /** Puts `data` at `path` with one rename (folders on the way are made); whether the file was new. */
  write(dir: string, path: string, data: Buffer): Promise<'created' | 'updated'>
}

/**
 * Where a process reads and writes the brain: the chat's own workspace (writable), or a job's folder (read only). The steps
 * run as a user that reaches nothing more by a link put in `dir` between a check and a use (agent-user.ts agentRun).
 */
export type BrainFolder = {
  dir: string
  files: BrainFiles
  writable: boolean
}

/** The most text read_file and load_skill give back, and the most a write takes. */
export const READ_MAX_BYTES = 256 * 1024
export const WRITE_MAX_BYTES = 1024 * 1024
/** The most entries a folder listing shows, and how deep. */
const LIST_MAX = 500
const LIST_DEPTH = 3
const SKILLS = '.claude/skills'
const SKILL_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
/** The stageable paths that are folders; CLAUDE.md is a file. */
const FOLDERS = STAGEABLE.filter((spec) => spec !== 'CLAUDE.md')
/** True for a stageable path: CLAUDE.md itself, or a stageable folder or a path under it. */
const inBrain = (path: string): boolean => path === 'CLAUDE.md' || FOLDERS.some((spec) => path === spec || path.startsWith(`${spec}/`))

type Result = Awaited<ReturnType<ToolDefinition['handler']>>
const text = (t: string): Result => ({ content: [{ type: 'text', text: t }] })
const fail = (t: string): Result => ({ isError: true, content: [{ type: 'text', text: t }] })

/**
 * A path of the brain as the agent may name it, or why it may not: relative, POSIX, under a stageable path. `write`:
 * a file path, never a stageable folder itself.
 */
export function brainPath(path: unknown, opts: { write?: boolean } = {}): { path: string } | { error: string } {
  if (typeof path !== 'string' || path.length === 0) return { error: 'path needs text.' }
  if (path.length > 300) return { error: 'path is too long.' }
  // Control and format characters (bidi marks, zero-width spaces) could make one name look like another on the card.
  if (/[\p{Cc}\p{Cf}\u2028\u2029\\]/u.test(path)) return { error: 'path has a control or format character, or a backslash.' }
  if (path.normalize('NFC') !== path) return { error: 'path must be in Unicode NFC form.' }
  if (path.startsWith('/')) return { error: `path is relative to the workspace, such as knowledge/INDEX.md, not ${JSON.stringify(path)}.` }
  const clean = path.endsWith('/') && !opts.write ? path.slice(0, -1) : path
  const parts = clean.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return { error: 'path has an empty part, . or ..' }
  // .git, .gitattributes, .gitignore, .gitmodules: git acts on them in the staging worktree.
  if (parts.some((p) => /^\.git/i.test(p))) return { error: 'path names a git file.' }
  if (!inBrain(clean)) return { error: `Only these paths can be ${opts.write ? 'written' : 'read'}: ${STAGEABLE.join(', ')}.` }
  if (opts.write && FOLDERS.includes(clean)) return { error: `${clean} is a folder: name a file in it.` }
  return { path: clean }
}

/** An error's first line, with the folder's own path left out. */
const shown = (folder: BrainFolder, err: unknown): string => {
  let line = String((err as Error)?.message ?? err).split('\n')[0]!
  for (const dir of new Set([folder.dir, resolve(folder.dir)])) line = line.replaceAll(dir, '.')
  return line.slice(0, 200)
}

function asText(path: string, file: { size: number; data: Buffer }): Result {
  if (file.data.includes(0)) return fail(`${path} is not a text file.`)
  const body = file.data.subarray(0, READ_MAX_BYTES).toString('utf8')
  return text(file.size > READ_MAX_BYTES ? `${body}\n… (cut at ${READ_MAX_BYTES} bytes of ${file.size})` : body)
}

export async function readBrainFile(folder: BrainFolder, raw: unknown): Promise<Result> {
  const p = brainPath(raw)
  if ('error' in p) return fail(p.error)
  let got: BrainRead
  try {
    got = await folder.files.read(folder.dir, p.path, { maxBytes: READ_MAX_BYTES + 1, depth: LIST_DEPTH, maxEntries: LIST_MAX + 1 })
  } catch (err) {
    return fail(`${p.path} cannot be read: ${shown(folder, err)}`)
  }
  if (!got) return fail(`There is no ${p.path}.`)
  if (got.kind === 'file') return asText(p.path, got)
  const names = got.entries.map((e) => `${e.path}${e.type === 'd' ? '/' : e.type === 'l' ? ' (link)' : ''}`).sort()
  if (names.length === 0) return text(`${p.path}/ is empty.`)
  const more = names.length > LIST_MAX ? '\n… and more (list a folder inside)' : ''
  return text(`${p.path}/ has:\n${names.slice(0, LIST_MAX).join('\n')}${more}`)
}

export async function loadSkill(folder: BrainFolder, name: unknown): Promise<Result> {
  if (typeof name !== 'string' || !SKILL_NAME.test(name)) return fail('name is a skill folder name, such as weekly-review.')
  const path = `${SKILLS}/${name}/SKILL.md`
  const limits = { maxBytes: READ_MAX_BYTES + 1, depth: 1, maxEntries: LIST_MAX }
  try {
    const skill = await folder.files.read(folder.dir, path, limits)
    if (skill?.kind === 'file') return asText(path, skill)
  } catch (err) {
    return fail(`The skill ${name} cannot be read: ${shown(folder, err)}`)
  }
  const all = await folder.files.read(folder.dir, SKILLS, limits).catch(() => null)
  const names =
    all?.kind === 'dir'
      ? all.entries
          .filter((e) => e.type === 'd')
          .map((e) => e.path)
          .sort()
      : []
  return fail(`There is no skill ${name}.${names.length > 0 ? ` The skills are: ${names.join(', ')}.` : ''}`)
}

export async function writeKnowledgeFile(folder: BrainFolder, rawPath: unknown, content: unknown): Promise<Result> {
  if (!folder.writable) return fail('This run may not change the brain.')
  const p = brainPath(rawPath, { write: true })
  if ('error' in p) return fail(p.error)
  if (typeof content !== 'string') return fail('content needs text.')
  const data = Buffer.from(content, 'utf8')
  if (data.length > WRITE_MAX_BYTES) return fail(`content is ${data.length} bytes, over the limit of ${WRITE_MAX_BYTES}.`)
  if (data.includes(0)) return fail('content is text: no NUL characters.')
  let was: 'created' | 'updated'
  try {
    was = await folder.files.write(folder.dir, p.path, data)
  } catch (err) {
    return fail(`${p.path} was not written: ${shown(folder, err)}`)
  }
  return text(
    `${was === 'created' ? 'Created' : 'Updated'} ${p.path} (${data.length} bytes). Staff see it in the staged changes of this chat.`,
  )
}

// ---- the folder steps

/** Every folder on the way to `$2` in workspace `$1`, from the top: a real folder, not a link; `make`: a missing one is made. */
const walk = (make: boolean) => `cd -- "$1" || exit 1
p=$2
a=.; rest=$p
while case $rest in */*) true ;; *) false ;; esac; do
  a=$a/\${rest%%/*}; rest=\${rest#*/}
  if [ -L "$a" ]; then echo "\${a#./} is a link" >&2; exit 3; fi
  if [ -e "$a" ] && ! [ -d "$a" ]; then echo "\${a#./} is a file, not a folder" >&2; exit 3; fi
  ${make ? 'if ! [ -e "$a" ]; then mkdir -- "$a" || exit 1; fi' : 'if ! [ -e "$a" ]; then echo none; exit 0; fi'}
done
if [ -L "$p" ]; then echo "$p is a link" >&2; exit 3; fi`

/** As the user of the steps: `$2` of workspace `$1`: none, a file (`$3` bytes at most), or a folder's entries (`$4` deep, `$5` at most, NUL-ended). */
const BRAIN_READ_SCRIPT = `${walk(false)}
if ! [ -e "$p" ]; then echo none; exit 0; fi
if [ -d "$p" ]; then
  echo dir
  cd -- "$p" || exit 1
  find -P . -mindepth 1 -maxdepth "$4" \\( -type d -o -type f -o -type l \\) -printf '%y %P\\0' | head -z -n "$5"
  exit 0
fi
if ! [ -f "$p" ]; then echo "$p is not a plain file" >&2; exit 3; fi
echo "file $(wc -c < "$p")"
exec head -c "$3" -- "$p"`

/** As the user of the steps: stdin to `$2` of workspace `$1`, through a temporary file outside the brain and one rename. */
const BRAIN_WRITE_SCRIPT = `${walk(true)}
if [ -d "$p" ]; then echo "$p is a folder: name a file in it" >&2; exit 3; fi
if [ -e "$p" ]; then was=updated; else was=created; fi
tmp=$(mktemp .write.XXXXXX) || exit 1
if cat > "$tmp" && chmod 644 -- "$tmp" && mv -fT -- "$tmp" "$p"; then echo "$was"; exit 0; fi
rm -f -- "$tmp"
exit 1`

/**
 * The steps as scripts of `run` (agent-user.ts agentRun). `topRun`: for a write of a file at the top of the workspace
 * (CLAUDE.md), whose folder only the agent user may change (agentTopRun); no folder is on the way there to swap.
 */
export function scriptBrainFiles(run: AgentRun, topRun: AgentRun = run): BrainFiles {
  return {
    read: async (dir, path, { maxBytes, depth, maxEntries }) => {
      const out = await run(BRAIN_READ_SCRIPT, [dir, path, String(maxBytes), String(depth), String(maxEntries)])
      const nl = out.indexOf(10)
      const head = out.subarray(0, nl < 0 ? out.length : nl).toString('utf8')
      const rest = nl < 0 ? Buffer.alloc(0) : out.subarray(nl + 1)
      if (head === 'none') return null
      if (head === 'dir') {
        const entries: BrainEntry[] = []
        for (const item of rest.toString('utf8').split('\0')) {
          const type = item[0]
          if ((type === 'd' || type === 'f' || type === 'l') && item[1] === ' ' && item.length > 2)
            entries.push({ type, path: item.slice(2) })
        }
        return { kind: 'dir', entries }
      }
      const size = /^file (\d+)$/.exec(head.trim())
      if (!size) throw new Error('the read gave no answer')
      return { kind: 'file', size: Number(size[1]), data: Buffer.from(rest) }
    },
    write: async (dir, path, data) => {
      const out = (await (path.includes('/') ? run : topRun)(BRAIN_WRITE_SCRIPT, [dir, path], data)).toString('utf8').trim()
      if (out !== 'created' && out !== 'updated') throw new Error('the write gave no answer')
      return out
    },
  }
}

/** The steps on this service's own files (no agent user), with the same refusals. */
export function localBrainFiles(): BrainFiles {
  /** Walks the folders on the way; false when one is missing and not made. */
  const way = (dir: string, path: string, make: boolean): boolean => {
    if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error('the workspace is not there')
    const parts = path.split('/')
    for (let i = 1; i < parts.length; i++) {
      const at = parts.slice(0, i).join('/')
      const st = lstatSync(join(dir, at), { throwIfNoEntry: false })
      if (!st) {
        if (!make) return false
        mkdirSync(join(dir, at))
      } else if (st.isSymbolicLink()) throw new Error(`${at} is a link`)
      else if (!st.isDirectory()) throw new Error(`${at} is a file, not a folder`)
    }
    if (lstatSync(join(dir, path), { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${path} is a link`)
    return true
  }
  const list = (dir: string, depth: number, max: number): BrainEntry[] => {
    const out: BrainEntry[] = []
    const visit = (rel: string, level: number) => {
      for (const d of readdirSync(join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (out.length >= max) return
        const path = rel ? `${rel}/${d.name}` : d.name
        const type = d.isDirectory() ? 'd' : d.isFile() ? 'f' : d.isSymbolicLink() ? 'l' : null
        if (!type) continue
        out.push({ type, path })
        if (type === 'd' && level < depth) visit(path, level + 1)
      }
    }
    visit('', 1)
    return out
  }
  return {
    read: async (dir, path, { maxBytes, depth, maxEntries }) => {
      if (!way(dir, path, false)) return null
      const st = lstatSync(join(dir, path), { throwIfNoEntry: false })
      if (!st) return null
      if (st.isDirectory()) return { kind: 'dir', entries: list(join(dir, path), depth, maxEntries) }
      if (!st.isFile()) throw new Error(`${path} is not a plain file`)
      const fd = openSync(join(dir, path), constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const size = fstatSync(fd).size
        const data = Buffer.alloc(Math.min(size, maxBytes))
        let at = 0
        while (at < data.length) {
          const n = readSync(fd, data, at, data.length - at, at)
          if (n === 0) break
          at += n
        }
        return { kind: 'file', size, data: data.subarray(0, at) }
      } finally {
        closeSync(fd)
      }
    },
    write: async (dir, path, data) => {
      way(dir, path, true)
      const st = lstatSync(join(dir, path), { throwIfNoEntry: false })
      if (st?.isDirectory()) throw new Error(`${path} is a folder: name a file in it`)
      const tmp = join(dir, `.write.${randomBytes(6).toString('hex')}`)
      writeFileSync(tmp, data, { flag: 'wx', mode: 0o644 })
      try {
        renameSync(tmp, join(dir, path))
      } catch (err) {
        unlinkSync(tmp)
        throw err
      }
      return st ? 'updated' : 'created'
    },
  }
}

const NO_FOLDER = 'This run has no brain folder to read.'

/** The three tools, for one scope's folder (null: none, e.g. for a tool list). */
export function harnessTools(folder: BrainFolder | null): ToolDefinition[] {
  // Each tool's own input type is narrower than the list's; the MCP server checks every input against its shape.
  return [
    tool(
      LOAD_SKILL,
      'Loads a skill: the SKILL.md of .claude/skills/<name>. Load the skill whose description fits the task before you start it.',
      { name: z.string().max(64).describe('The skill folder name, such as weekly-review') },
      async ({ name }) => (folder ? loadSkill(folder, name) : fail(NO_FOLDER)),
    ),
    tool(
      READ_FILE,
      'Reads a file of the brain (CLAUDE.md, knowledge/, assets/, .claude/skills/), or lists the names in a folder of it. Paths are relative, such as knowledge/INDEX.md.',
      { path: z.string().max(300).describe('A relative path, such as knowledge/INDEX.md or knowledge/products') },
      async ({ path }) => (folder ? readBrainFile(folder, path) : fail(NO_FOLDER)),
    ),
    tool(
      WRITE_KNOWLEDGE_FILE,
      'Writes a whole text file of the brain (CLAUDE.md, knowledge/, assets/, .claude/skills/): a new learning or an edit. Read the file first and send all of it. Staff review the change before it is kept; a job writes nothing.',
      {
        path: z.string().max(300).describe('A relative file path, such as knowledge/products/pricing.md'),
        content: z.string().describe('The whole new content of the file'),
      },
      async ({ path, content }) => (folder ? writeKnowledgeFile(folder, path, content) : fail('This run may not change the brain.')),
    ),
  ] as unknown[] as ToolDefinition[]
}
