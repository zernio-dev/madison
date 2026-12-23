// Madison's default texts (`defaults/`) name tools that not every Madison has: a cloud chat has only the ones of its own list (CHAT_TOOLS,
// packages/chat-tools), and a job has none. A model that reads "draw a chart with render_chart" and has no such tool promises a
// chart that never comes. So the texts are fitted to the tools that are there, by one rule and from one list: when a tool is added to the
// list, its texts are back, with no second text to write. Text only, with no import: the cloud's sandbox runs this file
// (infra/sandbox/agent-folder.mts).

/**
 * The tools that the default texts name and that a Madison may lack: Madison's own (tools.ts, agent-actions.ts; a test holds the two
 * together), and the two of Claude Code that need a person at the other end.
 */
export const NAMED_TOOLS = [
  'render_chart',
  'publish_report',
  'propose_rule',
  'sync_codebase',
  'web_fetch',
  'list_routines',
  'read_records',
  'create_routine',
  'edit_routine',
  'delete_routine',
  'edit_alert',
  'delete_alert',
  'launch_chat',
  'delete_chat',
  'AskUserQuestion',
  'ExitPlanMode',
] as const

/** The cloud's question and plan tools, and the tools of Claude Code that the default texts name for them (STANDS_FOR of packages/chat-tools; a test holds the two together). */
export const QUESTION_TOOL = { cloud: 'ask_question', named: 'AskUserQuestion' } as const
export const PLAN_TOOL = { cloud: 'propose_plan', named: 'ExitPlanMode' } as const

/** The tools of NAMED_TOOLS that are not among `has`. */
export const missingTools = (has: Iterable<string>): string[] => {
  const there = new Set<string>(has)
  for (const { cloud, named } of [QUESTION_TOOL, PLAN_TOOL]) if (there.has(cloud)) there.add(named)
  return NAMED_TOOLS.filter((name) => !there.has(name))
}

/** Whether `text` names one of `names`, as a whole word: `render_chart` and `mcp__madison__render_chart`, not `render_charts`. */
const namesOne = (text: string, names: readonly string[]): boolean =>
  names.some((name) => new RegExp(`(?:^|[^A-Za-z0-9_]|__)${name}(?![A-Za-z0-9_])`).test(text))

/** The sentences of a line, each with the space after it. An abbreviation can cut one in two; both parts then stay or go by themselves. */
const sentences = (line: string): string[] => line.match(/.+?(?:[.!?:](?=\s+[A-Z`*"(])\s+|$)/g) ?? [line]

const withoutNamed = (text: string, names: readonly string[]): string =>
  sentences(text)
    .filter((sentence) => !namesOne(sentence, names))
    .join('')
    .trimEnd()

/** A row whose first cell names a missing tool is about that tool. So is a row about something else that needs one (`needs`: its other cells name no tool that is there). */
function fitRow(row: string, names: readonly string[], known: readonly string[]): string | null {
  if (!namesOne(row, names)) return row
  const first = row.split('|')[1] ?? ''
  if (namesOne(first, names)) return null
  // A row about a tool that is there: only the sentences on the missing ones go.
  if (!namesOne(first, known)) return null
  return row
    .split('|')
    .map((cell) => (namesOne(cell, names) ? ` ${withoutNamed(cell.trim(), names)} ` : cell))
    .join('|')
}

/**
 * A default text for a Madison that lacks `missing`: a table row about such a tool, or that needs one, goes, and a paragraph that starts
 * with its name; elsewhere each sentence that names one goes, and a line with nothing left. Headings, frontmatter and code blocks stay
 * as they are. So a rule that must hold in every Madison never shares a sentence with a tool's name (a test holds the safety rules).
 */
export function fitText(text: string, missing: readonly string[]): string {
  if (missing.length === 0 || !namesOne(text, missing)) return text
  const known = NAMED_TOOLS.filter((name) => !missing.includes(name))
  const out: string[] = []
  let fence = false
  const lines = text.split('\n')
  const front = lines[0] === '---' ? lines.indexOf('---', 1) : -1
  lines.forEach((line, i) => {
    if (/^\s*(?:```|~~~)/.test(line)) fence = !fence
    if (i <= front || fence || /^#/.test(line) || !namesOne(line, missing)) return void out.push(line)
    if (line.startsWith('|')) {
      const row = fitRow(line, missing, known)
      if (row !== null) out.push(row)
      return
    }
    const [, lead = '', rest = ''] = /^(\s*(?:[-*]|\d+\.)?\s*)(.*)$/.exec(line) ?? []
    // A paragraph that starts with the tool's name is about it: its other sentences say nothing without it.
    if (missing.some((name) => rest.startsWith(`\`${name}`))) return
    const left = withoutNamed(rest, missing)
    if (left) out.push(`${lead}${left}`)
  })
  return out.join('\n')
}

/** A skill that is about a missing tool, by its description (its frontmatter): it is left out whole. */
function skillNeeds(skill: string, missing: readonly string[]): boolean {
  const front = /^---\n([\s\S]*?)\n---/.exec(skill)?.[1] ?? ''
  return namesOne(/^description:\s*(.*)$/m.exec(front)?.[1] ?? '', missing)
}

/**
 * The default files (path in `defaults/` to text) for a Madison that has the tools `has`: fitted, without the skills that need a missing
 * tool, and without the lines that send to such a skill.
 */
export function fitDefaults(files: ReadonlyMap<string, string>, has: Iterable<string>): Map<string, string> {
  const missing = missingTools(has)
  const gone = [...files].flatMap(([path, text]) => {
    const name = /^skills\/([^/]+)\/SKILL\.md$/.exec(path)?.[1]
    return name && skillNeeds(text, missing) ? [name] : []
  })
  const out = new Map<string, string>()
  for (const [path, text] of files) {
    if (gone.some((name) => path.startsWith(`skills/${name}/`))) continue
    if (!path.endsWith('.md')) {
      out.set(path, text)
      continue
    }
    // A list or table line that names the skill in backticks: `charts`.
    const lines = text.split('\n').filter((line) => !(/^\s*[-|]/.test(line) && gone.some((name) => line.includes(`\`${name}\``))))
    out.set(path, fitText(lines.join('\n'), missing))
  }
  return out
}

/** Where the templates of the company's files are in the cloud's sandbox (infra/sandbox/Dockerfile). */
const TEMPLATES_DIR = '/opt/madison/examples/company'

/** A run in the cloud: a chat, a chat whose brain could not be opened for changes this time, a chat in plan mode, or a job. */
export const RUN_KINDS = ['chat', 'chat-reads-only', 'chat-plan', 'job'] as const
export type RunKind = (typeof RUN_KINDS)[number]

/** What is different for a run in the cloud's sandbox, for all three CLIs. `tools`: Madison's own tools of this run. */
export function cloudNote({ kind, tools }: { kind: RunKind; tools: readonly string[] }): string {
  const chat = kind !== 'job'
  const keeps = kind === 'chat'
  const lines = [
    'You run in the cloud, in a sandbox of your own with a shell and files, and no Internet: only your tools reach outside.',
    'Your folder is `/workspace`. `CLAUDE.md`, `knowledge/`, `assets/` and `.claude/skills/` are there: the files of the company, and the defaults of Madison where the company has none.',
    keeps
      ? 'What you change in those four is kept: it is staged after your answer, and staff publish it or not. Nothing else that you write is kept. Do not run git on them.'
      : kind === 'chat-plan'
        ? `This chat is in plan mode: read and plan, and change nothing. What you change in a file is not kept, and a tool that changes something is refused. When the plan is ready, hand it over with \`${PLAN_TOOL.cloud}\`.`
        : chat
          ? 'In this turn you can only read them: what you change in a file now is not kept. When staff ask for such a change, say that it is not possible in this turn and that they can send the message again.'
          : 'This is a job: nothing that you write in a file is kept.',
    keeps
      ? `Where a text says \`examples/company/\`, the folder is \`${TEMPLATES_DIR}/\` here. A file of the company's layout that is not in your folder yet starts as a copy of its template there, at the same path. So does \`CLAUDE.md\` while it is still Madison's default.`
      : '',
    tools.length > 0
      ? `Madison's own tools in this chat (\`mcp__madison__*\`): ${tools.map((name) => `\`${name}\``).join(', ')}. There are no others.`
      : "There are none of Madison's own tools (`mcp__madison__*`) in this run.",
    tools.includes('web_fetch')
      ? 'Where a text says WebFetch, use `web_fetch`.'
      : 'Where a text says WebFetch, leave that step out: no web page can be read.',
    chat && tools.includes(QUESTION_TOOL.cloud) ? `Where a text says ${QUESTION_TOOL.named}, use \`${QUESTION_TOOL.cloud}\`.` : '',
    chat && tools.includes(PLAN_TOOL.cloud) ? `Where a text says ${PLAN_TOOL.named}, use \`${PLAN_TOOL.cloud}\`.` : '',
    chat && !tools.includes(QUESTION_TOOL.cloud)
      ? 'You have no tool that asks a question. To ask staff something, or to have a change confirmed, write the question at the end of your answer and stop there.'
      : '',
    'When a step needs a tool that you do not have, leave the step out and say so in your answer. Never say that it ran.',
  ]
  return lines.filter(Boolean).join('\n')
}
