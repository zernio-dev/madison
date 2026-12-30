// Guards that keep the login's personal claude.ai connectors (Gmail, Calendar, Docs)
// and anything else unexpected out of the agent.

import { lstatSync, readlinkSync, type Stats } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { AGENT_READ_TOOLS, AGENT_WRITE_TOOLS } from './agent-actions.ts'
import { anthropicKeyFor } from './anthropic-key.ts'
import { MCP_ENV_PREFIX } from './mcp.ts'
import { refusedFeatureEnv } from './refused-feature.ts'
import { readsSecret } from './shell-secrets.ts'
import {
  ALLOW,
  deny,
  isZernioJobRead,
  isZernioV2JobRead,
  type ToolDecision,
  ZERNIO_GATEWAY,
  ZERNIO_TOOL_PREFIX,
  ZERNIO_V2_GATEWAY,
  zernioJobDecision,
  zernioV2ToolName,
} from './zernio-guard.ts'

export {
  isZernioStagingCall,
  ZERNIO_GATEWAY,
  ZERNIO_STAGEABLE_WRITES,
  ZERNIO_TOOL_PREFIX,
  ZERNIO_V2_GATEWAY,
  type ZernioDecision,
  zernioDecision,
  zernioCallHosts,
  zernioNotRun,
  zernioSiteRefusal,
  zernioV2ToolName,
} from './zernio-guard.ts'

export const CLAUDE_AI_TOOL_PREFIX = 'mcp__claude_ai_'

/** Tools that make no sense for a headless, staff-facing service; removed from the model's context. */
export const DISALLOWED_TOOLS = [
  'mcp__claude_ai_*',
  'CronCreate',
  'CronDelete',
  'CronList',
  'RemoteTrigger',
  'ScheduleWakeup',
  'PushNotification',
  'EnterWorktree',
  'ExitWorktree',
  'DesignSync',
]

/**
 * Claude Code's tools that run a command (Bash, PowerShell, REPL, Monitor), and those that can hand work to something with a shell: a script
 * that starts agents (Workflow), and messages to other sessions on this computer. A scheduled run has none of them (config.ts shellInRoutines).
 * With Bash gone, Claude Code gives its search tools (Glob, Grep) by itself.
 */
export const SHELL_TOOLS = ['Bash', 'PowerShell', 'REPL', 'Monitor', 'Workflow', 'ListAgents', 'SendMessage']
/**
 * Claude Code's tools that change a file. A run with no shell has none of them: nobody watches it, and its answer says what it learned. So
 * no file of it waits in the folder for a command of a later turn, and no edit is in a chat that staff did not see.
 */
export const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit']
/** Claude Code's own tools for the web. */
export const WEB_TOOLS: readonly string[] = ['WebFetch', 'WebSearch']
/**
 * All of Claude Code's own tools that a run with no shell has: a tool of a later version is not in it. No subagents: one can work in a
 * checkout of its own or on another machine (`isolation`). The MCP tools are not of this list.
 */
export const NO_SHELL_TOOLS = ['Read', 'Glob', 'Grep', 'Skill', 'ToolSearch', ...WEB_TOOLS]

const CLAUDE_AI_NAME = /claude[\s._-]?ai/i

export const isClaudeAiTool = (toolName: string): boolean => toolName.startsWith(CLAUDE_AI_TOOL_PREFIX)

/**
 * The service starts the CLI with a strict MCP config holding only the servers of mcp.ts, so any
 * other server that shows up is unexpected. Returns a description of the violation, or null when clean.
 */
export function findConnectorViolation(
  servers: readonly { name: string }[],
  tools: readonly string[] = [],
  expectedServers: readonly string[] = [],
): string | null {
  const unexpected = servers.map((s) => s.name).filter((n) => CLAUDE_AI_NAME.test(n) || !expectedServers.includes(n))
  if (unexpected.length > 0) return `unexpected MCP servers attached: ${unexpected.join(', ')}`
  const badTools = tools.filter(isClaudeAiTool)
  if (badTools.length > 0) return `claude.ai connector tools exposed: ${badTools.slice(0, 5).join(', ')}`
  return null
}

/**
 * The Zernio key changes ads without an approval; MADISON_SECRET_KEY opens the one that a person typed in the web app. The keys
 * of the other model providers (docs/user/model-providers.md) are for their own runtime, never for Claude Code or its shell.
 */
const NOT_FOR_THE_AGENT: ReadonlySet<string> = new Set([
  'APP_CALLBACK_URL',
  // The address of the code repository can hold a token (codebase.ts gives it to git only).
  'CODE_REPO_URL',
  'ZERNIO_API_KEY',
  'ZERNIO_STAFF_API_KEY',
  'ZERNIO_RULES_API_KEY',
  'MADISON_SECRET_KEY',
  // The OpenAI key and endpoint are Codex's (runtime/codex-env.ts): Codex gets the key in its own env, the endpoint in its
  // config.toml. An address can hold a key.
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  // OpenRouter's key goes to its own Codex process (runtime/openrouter.ts).
  'OPENROUTER_API_KEY',
  // The Gemini endpoint is the Gemini CLI's (runtime/gemini-env.ts). An address can hold a key.
  'GOOGLE_GEMINI_BASE_URL',
])

/** `MADISON_SECRET_KEY_V1`, `_V2`...: the older keys of a rotation, which open stored keys (packages/core/madison/secrets/seal.ts). */
const OLDER_SECRET_KEY_PREFIX = 'MADISON_SECRET_KEY_'

const isServiceName = (key: string): boolean =>
  key.startsWith('MADISON_AGENT') ||
  key.startsWith('MADISON_APP_') ||
  key.startsWith(OLDER_SECRET_KEY_PREFIX) ||
  key.startsWith(MCP_ENV_PREFIX) ||
  NOT_FOR_THE_AGENT.has(key)

/**
 * What the CLI and its commands need: the user and the folders of the computer, the locale, the way to the internet, and the
 * settings and logins of Claude Code (Anthropic, Bedrock, Foundry, Vertex). The list is also in docs/internals/agent-api.md ("The agent's environment").
 */
const FOR_THE_AGENT: readonly RegExp[] = [
  /^(?:LC_|XDG_|CLAUDE_|ENABLE_|DISABLE_|ANTHROPIC_|AWS_|AZURE_|CLOUDSDK_|VERTEX_REGION_)/,
  /^(?:PATH|HOME|USER|LOGNAME|SHELL|TERM|LANG|LANGUAGE|TZ|TMPDIR|TMP|TEMP|NODE_ENV|NODE_OPTIONS|NODE_USE_SYSTEM_CA|NODE_USE_ENV_PROXY|LD_LIBRARY_PATH)$/,
  /^(?:HTTPS?_PROXY|ALL_PROXY|NO_PROXY|https?_proxy|all_proxy|no_proxy)$/,
  /^(?:NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR|NIX_SSL_CERT_FILE|CURL_CA_BUNDLE|REQUESTS_CA_BUNDLE|GIT_SSL_CAINFO)$/,
  /^(?:GOOGLE_APPLICATION_CREDENTIALS|GOOGLE_CLOUD_PROJECT|GCLOUD_PROJECT|CLOUD_ML_REGION|IDENTITY_ENDPOINT|IDENTITY_HEADER|MSI_ENDPOINT)$/,
  /^(?:API_TIMEOUT_MS|BASH_DEFAULT_TIMEOUT_MS|BASH_MAX_TIMEOUT_MS|BASH_MAX_OUTPUT_LENGTH|MAX_THINKING_TOKENS|MAX_MCP_OUTPUT_TOKENS|MAX_STRUCTURED_OUTPUT_RETRIES|SLASH_COMMAND_TOOL_CHAR_BUDGET|TASK_MAX_OUTPUT_LENGTH|USE_BUILTIN_RIPGREP|DO_NOT_TRACK)$/,
  // Its telemetry, without the headers, which can hold a key.
  /^OTEL_(?!.*HEADERS)/,
]

/**
 * Environment for the CLI child: the names above, and those that the settings add (`AGENT_ENV_PASS`). Never a secret of the service
 * or an MCP token; claude.ai connectors switched off. `MADISON_APP_*` is the web app's callback URL and token: with them the agent
 * could post to the web app's internal routes around the tools.
 */
export function childEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string | undefined> {
  const added = new Set((base.AGENT_ENV_PASS ?? '').split(/[\s,]+/))
  const passes = (key: string) => !isServiceName(key) && (added.has(key) || FOR_THE_AGENT.some((names) => names.test(key)))
  const env: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(base)) if (passes(key)) env[key] = value
  // The Anthropic API key that a person typed in the web app, unless this service's own settings have a Claude login (`anthropic-key.ts`).
  const key = anthropicKeyFor(base)
  if (key) env.ANTHROPIC_API_KEY = key
  Object.assign(env, refusedFeatureEnv())
  env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false'
  env.CLAUDE_AGENT_SDK_CLIENT_APP = 'madison-agentd/0.1.10'
  return env
}

/**
 * What a shell command must not name: the Zernio API and MCP hosts, the service's own port, the service's database
 * (the chat history its checks read), the files and variables that hold its keys, and process information. With them the model could write to an ad
 * account, approve a staged change, or call the chat app's internal routes, around the gateway rule above and the
 * checks in agent-actions.ts. A pattern check, so a best effort against a determined command, not a sandbox.
 */
const SHELL_OFF_LIMITS =
  /zernio\.com\/api|(?:mcp|api)\.zernio\.com|\.config\/madison-agentd|MCP_ZERNIO|MADISON_SECRET|MADISON_AGENT|MADISON_APP_|(?<![\w/])\/+proc(?![\w-])|(?<![\w/.-])proc\/(?:\d|self|\*)|madison-agentd\/agentd\.db|~\/secrets\b|\/home\/[^/\s]+\/secrets\b|\$HOME\/secrets\b|(?:127\.0\.0\.1|localhost|\[::1\]):8787\b/i

/** The shell may not read process information: `ps`, `pgrep` and `top` with arguments, where a command starts. */
const PROCESS_LIST =
  /(?:^|[;&|(\n`"'{]|\b(?:sudo|command|env|watch|xargs|nohup|nice|setsid|timeout|time|exec|busybox|then|do|else)\b)(?:[ \t]{1,9}(?:-\S{1,40}|\d[\w.]{0,9})){0,6}[ \t]{0,9}(?:\w{1,40}=\S{0,80}[ \t]{1,9}){0,6}(?:\/[\w/]{0,40}\/)?(?:(?:ps|pgrep)[ \t]+[-\w$]|(?:top|htop)[ \t]+-)/

/** `cwd` is the folder that the shell is in: a search through `.` depends on it. */
export function shellDecision(input: Record<string, unknown>, cwd?: string): ToolDecision {
  const command = typeof input.command === 'string' ? input.command : ''
  const secret = readsSecret(command, cwd)
  if (secret) return { behavior: 'deny', message: secret }
  if (!SHELL_OFF_LIMITS.test(command) && !PROCESS_LIST.test(command)) return { behavior: 'allow' }
  return {
    behavior: 'deny',
    message:
      'The shell may not reach the Zernio API, the Zernio MCP server, this service or its keys, or read process information. Use the Zernio tools; ad changes are staged for staff to approve.',
  }
}

/** Jobs fetch no pages. */
const WEB_FETCH = 'WebFetch'

const FILE_WRITE_TOOLS = ['Edit', 'Write']
/**
 * Claude Code's own tools that a job uses and that the CLI runs without asking: reading files (under the deny rules of
 * `.claude/settings.json`), loading a skill or a tool's schema, a subagent (each of its calls meets the gate too) and
 * the job's result. jobGateHook leaves them to the CLI; what the CLI asks about still goes to jobToolDecision.
 */
export const JOB_CLI_TOOLS: readonly string[] = ['Read', 'Glob', 'Grep', 'Skill', 'ToolSearch', 'Agent', 'Task', 'StructuredOutput']
/** Madison's routine and alert tools: they act for the chat's staff member, and a job has none. */
const CHAT_ONLY_TOOLS: readonly string[] = [...AGENT_READ_TOOLS, ...AGENT_WRITE_TOOLS]

/**
 * Jobs have no human to approve anything. Beyond the project allowlist they may only read: the ads
 * reads of the Zernio MCP server. Everything else is denied: a job writes no file and fetches no page.
 * The routine and alert tools are chat only: a job's madison server does not have them, and they are denied here too.
 */
export function jobToolDecision(
  toolName: string,
  input: Record<string, unknown>,
): { behavior: 'allow' } | { behavior: 'deny'; message: string } {
  if (CHAT_ONLY_TOOLS.includes(toolName))
    return { behavior: 'deny', message: `${toolName} is for chats only: a job does not read or change routines and alerts.` }
  if (FILE_WRITE_TOOLS.includes(toolName)) return { behavior: 'deny', message: `Jobs are read-only: ${toolName} is not allowed.` }
  if (toolName === WEB_FETCH) return { behavior: 'deny', message: 'Jobs fetch no pages: work from the data and the read tools.' }
  if (toolName.startsWith(ZERNIO_TOOL_PREFIX)) {
    const decision = zernioJobDecision(toolName, input)
    if (decision.behavior === 'allow' || toolName === ZERNIO_V2_GATEWAY) return decision
    // A read that a job may run, under a tool name that does not run it: the denial says the call that does.
    const read = jobReadOf(toolName, input)
    if (read && isZernioV2JobRead(read) && toolName !== `${ZERNIO_TOOL_PREFIX}${zernioV2ToolName(read)}`)
      return deny(`${toolName.slice(0, 80)} does not run ${read}. Call ${ZERNIO_V2_GATEWAY} with "operation_id": "${read}".`)
    return deny(`${decision.message}${jobToolHint(toolName)}`)
  }
  return {
    behavior: 'deny',
    message: `Jobs are read-only: ${toolName} is not allowed.${toolName === 'Bash' ? ' Use Read, Glob and Grep for files; for one very long line, Grep with `-o`.' : ''}${jobToolHint(toolName)}`,
  }
}

const MCP_TOOL_NAME = /^mcp__(.+?)__(.+)$/
/** Two edits at most: a typo, a missing letter, a wrong case. */
const MAX_TYPO = 2
/** Longer names get no hint: the model's guesses are short, and the comparison and the name pattern cost length × length. */
const MAX_COMPARED = 200

/** The tools that a job calls by an exact name: the gateways of the Zernio server, v2 and v1. */
const NAMED_JOB_TOOLS: readonly string[] = [ZERNIO_V2_GATEWAY, ZERNIO_GATEWAY]

/** Levenshtein distance, or `max + 1` as soon as it is sure to be above `max`. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    let low = i
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
      low = Math.min(low, row[j]!)
    }
    if (low > max) return max + 1
    prev = row
  }
  return Math.min(prev[b.length]!, max + 1)
}

/**
 * The allowed tool a refused MCP name was most likely meant to be, or null: a tool of the same server whose name ends
 * with `_` and the refused tool part, or the other way round (`mcp__zernio__operation` for
 * `mcp__zernio__call_operation`), or a name at most MAX_TYPO edits away. Only for the text of a denial and the job's
 * note about a missed read: the refused name stays refused, and nothing calls the allowed tool in its place.
 */
export function closeJobTool(toolName: string): string | null {
  if (toolName.length > MAX_COMPARED) return null
  const refused = MCP_TOOL_NAME.exec(toolName)
  if (!refused) return null
  let best: { tool: string; rank: number } | null = null
  for (const tool of NAMED_JOB_TOOLS) {
    const allowed = MCP_TOOL_NAME.exec(tool)
    if (!allowed || tool === toolName) continue
    const suffix = allowed[1] === refused[1] && (allowed[2]!.endsWith(`_${refused[2]}`) || refused[2]!.endsWith(`_${allowed[2]}`))
    const rank = suffix ? 0 : editDistance(toolName, tool, MAX_TYPO)
    if (rank <= MAX_TYPO && (!best || rank < best.rank)) best = { tool, rank }
  }
  return best?.tool ?? null
}

/**
 * The ads read that a call asks for, or null: what a gateway call names, also under a wrong tool name close to a gateway
 * or a wrong key, or the direct tool itself. Only for texts: it allows nothing.
 */
export function jobReadOf(toolName: string, input: Record<string, unknown>): string | null {
  const gateway = NAMED_JOB_TOOLS.includes(toolName) || closeJobTool(toolName) !== null
  const direct = toolName.startsWith(ZERNIO_TOOL_PREFIX) ? toolName.slice(ZERNIO_TOOL_PREFIX.length) : null
  const read = gateway ? (input.operation_id ?? input.operationId ?? input.name) : direct
  const known = toolName === ZERNIO_V2_GATEWAY ? isZernioV2JobRead : isZernioJobRead
  return typeof read === 'string' && known(read) ? read : null
}

/** What a denial adds so the model can call the right tool: the allowed tool with the closest name. */
function jobToolHint(toolName: string): string {
  const close = closeJobTool(toolName)
  return close ? ` The allowed tool closest to that name is ${close}: call ${close} instead.` : ''
}

/**
 * The gate as jobGateHook asks it, on every call: JOB_CLI_TOOLS pass, the rest is jobToolDecision's. A subagent with
 * `isolation` would work in a checkout of its own or on another machine, where this gate may not run.
 */
export function jobHookDecision(toolName: string, input: Record<string, unknown>): ReturnType<typeof jobToolDecision> {
  if ((toolName === 'Agent' || toolName === 'Task') && input.isolation)
    return { behavior: 'deny', message: 'A subagent of a job works in the folder of the job: start it without `isolation`.' }
  return JOB_CLI_TOOLS.includes(toolName) ? { behavior: 'allow' } : jobToolDecision(toolName, input)
}

/** The CLI's file tools and the fields of their input that name a path. */
const FILE_TOOL_FIELDS: Record<string, readonly string[]> = {
  Read: ['file_path'],
  Write: ['file_path'],
  Edit: ['file_path'],
  MultiEdit: ['file_path'],
  NotebookEdit: ['notebook_path'],
  NotebookRead: ['notebook_path'],
  Glob: ['path'],
  Grep: ['path'],
  LS: ['path'],
}
/** The tools that go down into the folders under their path. A missing path is the chat's folder. */
const SEARCH_TOOLS: readonly string[] = ['Glob', 'Grep', 'LS']
/** The matcher of the hook: every tool above. */
export const FILE_TOOLS_MATCHER = Object.keys(FILE_TOOL_FIELDS).join('|')

const GLOB_SIGN = /[*?[{]/

/** The part of a Glob pattern before its first wildcard: the folder that the search starts in. */
function globStart(pattern: string): string {
  const parts = pattern.split('/')
  const at = parts.findIndex((part) => GLOB_SIGN.test(part))
  return (at < 0 ? parts.slice(0, -1) : parts.slice(0, at)).join('/')
}

export type JobsFolderGuard = {
  /** The jobs' folder (agent-user.ts jobsDirOf). */
  jobsDir: string
  /** The home of the CLI's user, for `~`. The shell user cannot write there, so it holds no link of the shell user. */
  home: string
  /** lstat(2) and readlink(2); tests pass their own. */
  lstat?: (path: string) => Stats
  readlink?: (path: string) => string
}

/**
 * Paths whose meaning depends on the process that reads them: `/proc/self` is this service here and the CLI there, so
 * the CLI would reach what this check never sees (`/proc/self/cwd/..` is the CLI's folder of chats).
 */
const PER_PROCESS = /^\/(?:proc|dev\/(?:fd|stdin|stdout|stderr))(?:\/|$)/

type Walked = { path: string } | { perProcess: true } | null

/**
 * Where `raw` (absolute) goes, one name at a time as the OS walks it: a link's target goes in place of the link, and `..`
 * goes up from where the walk really is. The names after the last one that exists are plain names that the tool would
 * make. `{ perProcess }` for a path in /proc or /dev/fd, typed or behind a link. Null when that cannot be known: a `..`
 * after a missing name, a loop, a folder this service cannot enter (unless `closedOk` says that only the CLI user can
 * make anything in it).
 */
function walk(raw: string, guard: Pick<JobsFolderGuard, 'lstat' | 'readlink'>, closedOk: (dir: string) => boolean): Walked {
  const lstat = guard.lstat ?? lstatSync
  const readlink = guard.readlink ?? readlinkSync
  const parts = raw.split('/')
  let at = '/'
  let links = 0
  while (parts.length > 0) {
    const name = parts.shift()!
    if (name === '' || name === '.') continue
    if (name === '..') {
      at = dirname(at)
      continue
    }
    const next = at === '/' ? `/${name}` : `${at}/${name}`
    if (PER_PROCESS.test(next)) return { perProcess: true }
    let st: Stats
    try {
      st = lstat(next)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      const missing = code === 'ENOENT' || code === 'ENOTDIR'
      if ((!missing && !(code === 'EACCES' && closedOk(at))) || parts.includes('..')) return null
      return { path: [next, ...parts.filter((part) => part !== '' && part !== '.')].join('/') }
    }
    if (st.isSymbolicLink()) {
      if (++links > 40) return null
      let target: string
      try {
        target = readlink(next)
      } catch {
        // Swapped between lstat and readlink: no answer.
        return null
      }
      parts.unshift(...target.split('/'))
      if (target.startsWith('/')) at = '/'
      continue
    }
    at = next
  }
  return { path: at }
}

/** A screenshot's name, whose space Claude Code's Read also tries the other way when the file is missing. */
const SCREENSHOT_NAME = /^(.+)([ \u202f])(AM|PM)(\.png)$/

const inside = (path: string, dir: string): boolean => dir === '/' || path === dir || path.startsWith(`${dir}/`)

/**
 * A check that catches a chat's file tools on their way into the jobs' folder: a mistake, such as a job's
 * file named by accident. It is NOT a boundary. A chat's CLI runs as the agent user, the same user that owns the jobs'
 * folders, so a chat that sets out to reach them can (docs/user/agent-user.md, "What stays open"); only a user of its own for
 * jobs closes that. The deny rules of chatSessionOptions are a second such check. It walks each path of the call as the OS does (walk: links, `..` after a link), and refuses one that ends in the
 * jobs' folder, and for a search one that holds it. It refuses /proc and /dev/fd, whose links mean the CLI's own process
 * there. A folder that this service cannot enter is refused too, unless it is in the CLI user's home or a folder of that
 * user's own that no one else can enter (its temporary files): there the shell user cannot put a link. A link that a
 * command swaps in after this check is not seen here (docs/user/agent-user.md).
 */
export function jobsFolderDecision(toolName: string, input: Record<string, unknown>, cwd: string, guard: JobsFolderGuard): ToolDecision {
  // A hook that throws lets the call go on (Claude Code's default), so any error here is a refusal.
  try {
    return decideJobsFolder(toolName, input, cwd, guard)
  } catch (err) {
    const why = String((err as Error | null)?.message ?? err).slice(0, 120)
    return deny(`${toolName}: the path could not be checked (${why}). Name a path in this chat's folder.`)
  }
}

/** Each path that a call of a file tool can open, as typed and as Claude Code may read it; '' for one that cannot be known. Null for another tool. */
function pathsOfCall(
  toolName: string,
  input: Record<string, unknown>,
  cwd: string,
  homeDir: string,
): { paths: string[] } | { refused: ToolDecision } | null {
  const fields = FILE_TOOL_FIELDS[toolName]
  if (!fields) return null
  const search = SEARCH_TOOLS.includes(toolName)
  const raw: string[] = []
  const absolute = (path: string): string | null => {
    if (path === '~' || path.startsWith('~/')) return `${homeDir}/${path.slice(1)}`
    if (path.startsWith('~')) return null
    return path.startsWith('/') ? path : `${cwd}/${path}`
  }
  // Each value as typed, and as Claude Code may open it: trimmed and in NFC before `~` and the chat's folder are added.
  const forms = (value: string): string[] => [...new Set([value, value.trim().normalize('NFC')])]
  for (const field of fields) {
    const value = input[field]
    if (typeof value === 'string' && value.trim() !== '') raw.push(...forms(value).map((form) => absolute(form) ?? ''))
    else if (search) raw.push(cwd)
  }
  if (toolName === 'Glob' && typeof input.pattern === 'string') {
    // `..` after a wildcard or in braces ({..,x}) is not in the part before the first wildcard.
    if (input.pattern.includes('..')) return { refused: deny('Glob: a pattern with .. is not taken in a chat. Give the folder as `path`.') }
    const bases = typeof input.path === 'string' && input.path.trim() !== '' ? forms(input.path).map((form) => absolute(form)) : [cwd]
    for (const pattern of forms(input.pattern)) {
      const start = globStart(pattern)
      // The folder that the search starts in is trimmed and in NFC too (`/w/.jobs /**` searches /w/.jobs).
      if (pattern.startsWith('/')) raw.push(...forms(`/${start}`))
      else for (const base of bases) raw.push(...(base === null ? [''] : forms(`${base}/${start}`)))
    }
  }
  // A Read of a missing `… AM.png` or `… PM.png` opens the same name with the other space (U+0020 or U+202F) in its place.
  if (toolName === 'Read')
    for (const path of [...raw]) {
      const swapped = SCREENSHOT_NAME.exec(path)
      if (swapped) raw.push(`${swapped[1]}${swapped[2] === ' ' ? '\u202f' : ' '}${swapped[3]}${swapped[4]}`)
    }
  return { paths: raw }
}

function decideJobsFolder(toolName: string, input: Record<string, unknown>, cwd: string, guard: JobsFolderGuard): ToolDecision {
  const call = pathsOfCall(toolName, input, cwd, guard.home)
  if (call === null) return ALLOW
  if ('refused' in call) return call.refused
  const raw = call.paths
  const lstat = guard.lstat ?? lstatSync
  const search = SEARCH_TOOLS.includes(toolName)
  const reads = search || toolName === 'Read' || toolName === 'NotebookRead'
  const ownUid = ((): number | null => {
    try {
      return lstat(guard.jobsDir).uid
    } catch {
      return null
    }
  })()
  const home = walk(guard.home, guard, () => false)
  // A folder that only the CLI user can enter and change: its home, or, for a read, one of its own with nothing open to
  // others (its temporary files, where Claude Code makes links of its own that this service cannot see).
  const closedOk = (dir: string): boolean => {
    if (home && 'path' in home && inside(dir, home.path)) return true
    if (!reads) return false
    try {
      const st = lstat(dir)
      return ownUid !== null && st.uid === ownUid && (st.mode & 0o077) === 0
    } catch {
      return false
    }
  }
  const jobs = walk(guard.jobsDir, guard, () => false)
  const jobsPath = jobs && 'path' in jobs ? jobs.path : guard.jobsDir
  const refused = deny(
    `Chats do not reach the jobs' folder (${guard.jobsDir}): a job works there alone. Use the files of this chat's own folder.`,
  )
  const hits = (path: string): boolean => [guard.jobsDir, jobsPath].some((dir) => inside(path, dir) || (search && inside(dir, path)))
  for (const typed of raw) {
    if (typed === '') return deny(`${toolName}: a path that starts with ~ and another user's name cannot be checked. Name the full path.`)
    // As the OS walks it, and with `..` taken away as text, as Claude Code may open it. Both must stay out.
    for (const path of new Set([typed, resolve(typed)])) {
      if (hits(resolve(path))) return refused
      const where = walk(path, guard, closedOk)
      if (where !== null && 'perProcess' in where)
        return deny(`${toolName}: /proc and /dev/fd are not taken in a chat: their paths mean another process there.`)
      if (where === null)
        return deny(
          `${toolName}: cannot check where ${path} goes (a folder on the way is closed, a loop of links, or .. after a missing name). Name a path in this chat's folder.`,
        )
      if (hits(where.path)) return refused
    }
  }
  return ALLOW
}

export type OwnFilesGuard = Omit<JobsFolderGuard, 'jobsDir'> & {
  /** The folders whose files the chat may open: its own folder and that of its conversation. None: it opens no file. */
  own: readonly string[]
}

/**
 * Keeps the file tools of a chat that an app wrote in (app-chats.ts) in the chat's own folders. The CLI's user can read more than the
 * brain, its own model login included, and what such a chat reads goes to whoever holds the app's key. Such a chat has no shell and
 * writes no file, so nothing in it can put a link in place after this check. Every way to read the call must stay inside.
 */
export function ownFilesDecision(toolName: string, input: Record<string, unknown>, cwd: string, guard: OwnFilesGuard): ToolDecision {
  const refused = deny(
    `${toolName}: an app wrote in this chat, so it opens only the files of its own folder. Name a path in this chat's folder.`,
  )
  try {
    const call = pathsOfCall(toolName, input, cwd, guard.home)
    if (call === null) return ALLOW
    if ('refused' in call) return call.refused
    // The CLI user's home: this service may not enter it, and only that user makes links there.
    const home = walk(guard.home, guard, () => false)
    const closedOk = (dir: string): boolean => home !== null && 'path' in home && inside(dir, home.path)
    const own = guard.own.flatMap((dir) => {
      const where = walk(dir, guard, closedOk)
      return where !== null && 'path' in where ? [{ named: resolve(dir), real: where.path }] : []
    })
    for (const typed of call.paths) {
      if (typed === '') return refused
      for (const path of new Set([typed, resolve(typed)])) {
        const where = walk(path, guard, closedOk)
        if (where === null || !('path' in where) || !own.some(({ real }) => inside(where.path, real))) return refused
        if (!own.some(({ named, real }) => inside(resolve(path), named) || inside(resolve(path), real))) return refused
      }
    }
    return ALLOW
  } catch {
    return refused
  }
}
