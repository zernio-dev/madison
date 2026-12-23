// Madison's instructions as one text, for the agent programs that do not read CLAUDE.md and its skills by themselves (Codex, Gemini).
// Only Node's own modules and always-loaded.ts are imported: the cloud's sandbox runs this file too (infra/sandbox/agent-folder.mts).

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, sep } from 'node:path'
import { ALWAYS_LOADED_CAP, MASTER, masterImports } from '../always-loaded.ts'

type Read = (path: string) => string | null

/** A file's text under `root`, or null: also for a path that leaves `root`, by `..` or through a link. */
const readOrNull =
  (root: string): Read =>
  (path) => {
    try {
      const top = realpathSync(root)
      const real = realpathSync(join(top, path))
      if (!real.startsWith(top + sep)) return null
      return readFileSync(real, 'utf8')
    } catch {
      return null
    }
  }

/** name and description of each skill in `<cwd>/.claude/skills/<name>/SKILL.md`. */
export function listSkills(cwd: string): { name: string; description: string }[] {
  const dir = join(cwd, '.claude', 'skills')
  if (!existsSync(dir)) return []
  const out: { name: string; description: string }[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const text = readOrNull(dir)(join(entry.name, 'SKILL.md'))
    if (text === null) continue
    const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? ''
    const field = (key: string) =>
      new RegExp(`^${key}:\\s*(.*)$`, 'm')
        .exec(front)?.[1]
        ?.trim()
        .replace(/^["']|["']$/g, '') ?? ''
    out.push({ name: field('name') || entry.name, description: field('description') })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** The company text names Claude Code's tools: what to do in their place, for Codex and Gemini alike. */
export const RUNTIME_NOTE =
  'The company text and the skills below were written for another agent program with more tools. Where they say to use Bash, WebFetch, WebSearch, Read, Glob, Grep, Write or Edit: read a file of the company folder with read_file (a skill with load_skill), write knowledge with write_knowledge_file when you have it, read a web page with web_fetch when you have it (WebSearch has no match: read the pages you know, such as the pages of the site itself), and use your other tools for the rest. When a step needs a shell command or a web page that none of your tools gives, leave it out and say so in your answer; never say that it ran.'

/** CLAUDE.md with the files it imports, as Claude Code loads them, cut at the same cap; '' with no CLAUDE.md. */
function companyText(read: Read): string {
  const master = read(MASTER)
  if (master === null) return ''
  const parts = [`# ${MASTER}\n\n${master}`]
  for (const path of new Set(masterImports(master))) {
    if (path === MASTER) continue
    const text = read(path)
    if (text !== null) parts.push(`# ${path}\n\n${text}`)
  }
  const body = parts.join('\n\n')
  return Buffer.byteLength(body) > ALWAYS_LOADED_CAP ? Buffer.from(body).subarray(0, ALWAYS_LOADED_CAP).toString('utf8') : body
}

/**
 * The base instructions of a Codex thread: how Madison runs Codex, the skills it can load, then CLAUDE.md with the
 * files it imports, as Claude Code loads them, cut at the same cap.
 */
export function codexInstructions(cwd: string, read: Read = readOrNull(cwd)): string {
  const skills = listSkills(cwd)
  const head = [
    'You are Madison, an agent for a marketing team. You work only through the tools you are given: there is no shell and no file system.',
    'A tool call can be refused, or wait until a staff member allows it in the chat. When a call is refused, say so and do not try another way around the refusal.',
    // The company text and the skills are written for Claude Code (guidelines.md, skills): its tool names mean nothing here.
    RUNTIME_NOTE,
    skills.length
      ? `Skills: before a task that one of these covers, call the load_skill tool with its name and follow what it says.\n${skills.map((s) => `- ${s.name}: ${s.description}`).join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n')
  return [head, companyText(read)].filter(Boolean).join('\n\n')
}

/**
 * The instructions of a Codex or Gemini run that has a shell and files (the cloud's sandbox), where these CLIs read neither CLAUDE.md nor
 * the skills by themselves: `note` (cloudNote), the skills by their files, then the company text.
 */
export function fileInstructions(cwd: string, note: string, read: Read = readOrNull(cwd)): string {
  const skills = listSkills(cwd)
  return [
    'You are Madison, an agent for a marketing team.',
    note,
    skills.length
      ? `Skills: before a task that one of these covers, read its file \`.claude/skills/<name>/SKILL.md\` and follow what it says. A message that starts with \`/<name>\` asks for that skill, with the rest of the line as its argument.\n${skills.map((s) => `- ${s.name}: ${s.description}`).join('\n')}`
      : '',
    companyText(read),
  ]
    .filter(Boolean)
    .join('\n\n')
}
