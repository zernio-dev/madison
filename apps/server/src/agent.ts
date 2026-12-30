import { randomBytes } from 'node:crypto'
import { readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { query } from '@anthropic-ai/claude-agent-sdk'
import type {
  HookCallbackMatcher,
  McpServerConfig,
  McpServerStatus,
  Options,
  PermissionResult,
  Query,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import { AGENT_WRITE_TOOLS, isUnattendedTurn, siteRefusalOf, writeHookDecision } from './agent-actions.ts'
import { isAppChat, withoutFileMentions } from './app-chats.ts'
import { agentWorkspaces, brainRuns, cliLaunch, jobsDirOf, workFoldersOf } from './agent-user.ts'
import { type BrainFolder, localBrainFiles, scriptBrainFiles } from './harness-tools.ts'
import { type HeldCall, mcpServersFor, type ProxyHost } from './mcp-proxy.ts'
import { keysIn, maskForLog, programLine, ProgramLines } from './runtime/program-lines.ts'
import { callbackTargetOf, type Config } from './config.ts'
import { CUSTOM_PREFIX, STEP_FAILED, storable } from '@madison/chat-tools'
import type { CustomMcp } from './custom-mcp.ts'
import {
  errorForLog,
  keyErrorForLog,
  type ModelErrorKind,
  type ModelErrorSignal,
  type ModelProviderName,
  modelErrorKindOf,
  modelErrorText,
  programLineForLog,
  reportError,
} from '@madison/errors'
import {
  childEnv,
  DISALLOWED_TOOLS,
  SHELL_TOOLS,
  NO_SHELL_TOOLS,
  WEB_TOOLS,
  WRITE_TOOLS,
  FILE_TOOLS_MATCHER,
  findConnectorViolation,
  isClaudeAiTool,
  jobHookDecision,
  type JobsFolderGuard,
  jobsFolderDecision,
  type OwnFilesGuard,
  ownFilesDecision,
  shellDecision,
  ZERNIO_TOOL_PREFIX,
  type ZernioDecision,
  zernioDecision,
  zernioCallHosts,
  zernioNotRun,
  zernioSiteRefusal,
} from './guard.ts'
import { InputQueue } from './input-queue.ts'
import { CARD_KEEPS_PLACE_MS, type CancelReason, RequestRegistry, type Resolution } from './requests.ts'
import { type FeatureStart, featureStart, noteRefusedFeature } from './refused-feature.ts'
import type { ChatImages } from './chat-images.ts'
import { codebase } from './codebase.ts'
import { type KeyCall, type LastCalls, modelErrorForLog } from './last-calls.ts'
import { LOGIN_NEEDED, LOGIN_NEEDED_MESSAGE, type LoginWatch } from './login.ts'
import { liveFolder } from './overlay.ts'
import { openToShell } from './shell-folders.ts'
import { defaultTranscriptsRoot, transcriptsDirOf, type WorkspaceStore, Workspaces } from './staging.ts'
import { CONVERSATION_START, type Store } from './store.ts'
import { SubagentTracker } from './subagents.ts'
import { removeChatFiles } from './runtime/chat-files.ts'
import { claudeProcess } from './runtime/claude.ts'
import { codexInstructions } from './runtime/instructions.ts'
import {
  checkCodexServers,
  CODEX_LOGIN_MESSAGE,
  type CodexQuestion,
  type CodexServer,
  codexProcess,
  isCodexConversation,
  isOpenRouterConversation,
  unavailableProcess,
} from './runtime/codex.ts'
import { GEMINI_DEFAULT_MODEL } from './runtime/gemini-base.ts'
import { OPENROUTER_DEFAULT_MODEL, OPENROUTER_LOGIN_MESSAGE, openRouterWasOn } from './runtime/openrouter.ts'
import { GEMINI_LOGIN_MESSAGE, type GeminiHost, geminiMcp, geminiProcess, isGeminiConversation } from './runtime/gemini.ts'
import { openRouterHost } from './features.ts'
import { providerName } from './model-choice.ts'
import type { AgentEvent, AgentProcess, UserTurn } from './runtime/types.ts'
import { MADISON_SERVER, MADISON_TOOLS, madisonServer, WEB_FETCH_TOOL_ID } from './tools.ts'
import { webUrl } from './web-page.ts'
import {
  CHAT_CLOSED,
  conflict,
  HttpError,
  notFound,
  type AgentRequest,
  type PermissionMode,
  type PersistedEvent,
  type QuestionSpec,
  type RequestReply,
  type Session,
  type SessionStatus,
} from './types.ts'

/** An `error` event whose message is Madison's own words. An older `internal` one with no error id can hold raw text, so the app does not show it. */
const NOTICE = 'notice'
/** How the answer to a call starts whose card the person refused. */
/** For a decision of an app from before it named the set. The app says the same to a service from before (packages/core agent-client.ts). */
const OTHER_VERSION =
  "Madison's app and her agent service have different versions, so nothing was published. The owner updates both with `npx @zernio/madison@latest update`. Then reload the page and publish"
const REFUSED_ON_CARD = 'The user denied this action'
/** What the agent gets when a card ran out of time (requests.ts CARD_MS, or makeRoom): the turn goes on. */
const NOBODY_ANSWERED = 'Nobody answered this card, so it is closed. Say what you need from staff and end your answer.'
/** What the agent gets for a question, or for a step that needs an Allow, in a scheduled run: no card opens there, and the turn goes on. */
const NOBODY_ANSWERS =
  'Nobody is watching this run, so nobody answers a question. Decide yourself, state the assumption in your answer, and go on.'
const NOBODY_ALLOWS =
  'Nobody is watching this run, so nobody can allow this step, and it did not run. Go on without it: decide yourself, and state the assumption in your answer.'
const AGENT_NOT_STARTED = 'Madison could not start this answer. Send your message again. If it fails again, restart Madison.'
const CONNECTOR_REFUSED =
  'Madison stopped this answer: the agent had a connector that is not in the settings, such as one of the Claude login itself (claude.ai). Turn it off there, then try again.'

/** The words for a turn that ended with an error. `logged`: what the log gets in place of the error itself. */
type TurnError = { text: string; logged?: string | null; kind?: ModelErrorKind; provider?: ModelProviderName }

/** What the person reads when the model or its program failed, by the kind of the error. */
const modelText = (live: Live, signal: ModelErrorSignal): TurnError => {
  const provider = live.runtime ?? 'claude'
  const kind = modelErrorKindOf(provider, signal)
  return { text: modelErrorText({ provider, kind, run: 'chat' }), logged: keyErrorForLog(provider, signal), kind, provider }
}

const INTERRUPT_GRACE_MS = 10_000
/**
 * A turn whose result came while the CLI still works ends when the CLI says its session is idle (or, from a CLI that
 * does not say, with its next result after the last background subagent ended). If that does not come, and the CLI
 * stays quiet this long after a result with no background subagent left, the turn ends with the result it has.
 */
export const HELD_QUIET_MS = 5 * 60_000
const DAY_MS = 24 * 60 * 60 * 1000
/**
 * A deleted chat is purged after this many days. One day more than the app's 30, so a chat the app can still restore
 * always has its log and staged edits here.
 */
export const PURGE_AFTER_DAYS = 31
const PURGE_FIRST_RUN_MS = 60_000
/** While something waits for a place, the cards are looked at this often. */
const ROOM_CHECK_MS = 60_000

type TurnDetails = {
  result: string | null
  numTurns: number
  durationMs: number
  costUsd: number
  usage: { inputTokens: number; outputTokens: number }
}

/** A turn's images that a crash left behind. */
function removeLeftImages(dir: string): void {
  try {
    for (const name of readdirSync(dir)) unlinkSync(join(dir, name))
  } catch {}
}

type Runtime = 'claude' | 'codex' | 'gemini' | 'openrouter'
const RUNTIME_NAME: Record<Runtime, string> = { claude: 'CLI', codex: 'Codex', gemini: 'Gemini', openrouter: 'Codex on OpenRouter' }

/**
 * The chat's line when a scheduled run (a routine or a follow-up) cannot go on in a Claude chat: new chats run on `now`,
 * and Claude Code's login is refused. The page shows no Claude sign-in on such an install, so the line names who can.
 */
export const claudeChatMessage = (now: Runtime): string =>
  `This chat runs on Claude, and Claude Code has no working login, so this scheduled run did not run. New chats run on ${now === 'codex' ? 'OpenAI' : providerName(now)}: set the routine to "A new chat each run", or ask for the follow-up again in a new chat. Else the person who runs Madison logs in to Claude (docs/user/claude-login.md).`

type Live = {
  sessionId: string
  /** The agent process of the chat (runtime/types.ts). */
  proc: AgentProcess
  /** Which agent program runs the chat; a test's Live without it runs on Claude. */
  runtime?: Runtime
  /** Ends this process's MCP proxy key (a no-op without the proxy). */
  releaseMcp?: () => void
  /** The MCP servers that this process started with: the configured ones can change while it runs (zernio-key.ts). */
  expectedServers: string[]
  /** The Zernio key or the chat's model changed: the process closes after its turn, or at the next message, which starts a new one. */
  outdated?: boolean
  /** A Claude process that started with no model asked for: it runs on the default of Claude Code. */
  byDefault?: boolean
  /** With the person's own MCP servers on: this process started for a scheduled run, so it has none of them (customServers). */
  forRun?: boolean
  /** The process has a shell (hasShell): fixed at its start. Only Claude Code has one. */
  shell?: boolean
  /** Resolves once the pre-flight connector check passed; rejects when it failed. */
  ready: Promise<void>
  turnActive: boolean
  turnStartedAt: number
  interrupted: boolean
  initSent: boolean
  /** The MCP servers and statuses last sent to the app, serialized. */
  mcpStatus: string
  closed: boolean
  /** Its card ended to make room (makeRoom): its place comes free when this turn ends. */
  makesRoom?: boolean
  currentMessageId: string | null
  idleTimer: NodeJS.Timeout | null
  interruptTimer: NodeJS.Timeout | null
  idleSince: number
  /** The conversation's worktree (staging.ts), or the live checkout when it could not be created. */
  cwd: string
  /** The process forks the conversation at a rewind point and has not reported its new session yet. */
  rewinding: boolean
  /** The subagents this process runs, for the chat's marker and for holding the turn open. */
  subagents: SubagentTracker
  /** The main reply ended while background subagents still ran: what its results reported so far. */
  held: TurnDetails | null
  heldTimer: NodeJS.Timeout | null
  /** What the CLI last said of its session (`session_state_changed`); null from a CLI that does not say. */
  cliState: 'idle' | 'running' | 'requires_action' | null
  /** Claude Code refused its login in the running turn: the turn ends with the sign-in card, not with the CLI's text. */
  loginRefused?: boolean
  /** Whether this process leaves out what an organization can refuse (refused-feature.ts): fixed at its start. */
  feature: FeatureStart
  /** The message of the running turn, until something of its answer came. */
  unanswered?: UserTurn | null
  /** It has the message of a process that was refused (sendOnceMore), so its fork is no edit of the person. */
  onceMore?: boolean
  /** The program's word for the provider's refusal in this turn (`rate_limit`, `billing_error`). */
  modelError?: string | null
  /** The steps that the person refused in this turn: a tool use id, or REFUSED_ON_CARD for a card of the MCP proxy, whose id the CLI does not know. */
  declined?: Set<string>
  /** A Codex turn: the id of the access in use when it started (SessionManager.codexAccessId). */
  codexAccess?: string | null
  /** The same turn: a key or a login (SessionManager.codexAccessKind). */
  codexKind?: 'key' | 'login'
  /** The running turn, for the sign beside the key that it started with. */
  keyCall?: KeyCall | null
  /** The main thread writes again after a held result (it answers what a subagent sent back): no quiet limit then. */
  heldAnswering: boolean
}

/**
 * How a process picks up a chat's Claude conversation: the whole of it, or (after a rewind) only up to the kept
 * entry, forked into a new session so the original file stays as it was.
 */
export function resumeOptions({
  sdkSessionId,
  resumeAt,
}: {
  sdkSessionId: string | null
  resumeAt: string | null
}): Pick<Options, 'resume' | 'resumeSessionAt' | 'forkSession'> {
  if (!sdkSessionId) return {}
  return resumeAt ? { resume: sdkSessionId, resumeSessionAt: resumeAt, forkSession: true } : { resume: sdkSessionId }
}

type QueueEntry = { sessionId: string | null; run: () => void }

// The in-process madison server is not a connection staff need to watch; the app's status leaves it out.
const mcpSummary = (servers: readonly { name: string; status: string }[]) =>
  servers.filter((s) => s.name !== MADISON_SERVER).map(({ name, status }) => ({ name, status }))

/** Every MCP server the agent may have: the configured ones plus the in-process madison server. */
export const expectedServers = (cfg: Config): string[] => [...Object.keys(cfg.mcp.servers), MADISON_SERVER]

/** As `expectedServers`, on Codex: one app-server runs the chats and the jobs, so each can see the names of the person's own servers too. */
const expectedOnCodex = (cfg: Config): string[] => [...expectedServers(cfg), ...Object.keys(cfg.customMcp?.configs() ?? {})]

export type Log = (msg: string) => void

/**
 * The CLI ignores `permissions.allow` from project settings until the workspace has been trusted
 * interactively, which never happens for a headless service. The project file stays the single
 * source of truth: its allow rules are read here and passed explicitly. Deny rules need no help.
 */
function readProjectAllowlist(agentCwd: string): string[] {
  try {
    const settings = JSON.parse(readFileSync(join(agentCwd, '.claude', 'settings.json'), 'utf8'))
    const allow = settings?.permissions?.allow
    return Array.isArray(allow) ? allow.filter((rule): rule is string => typeof rule === 'string') : []
  } catch {
    return []
  }
}

const seenStderr = new Set<string>()

const denyThroughHook =
  (decide: (input: Record<string, unknown>, toolName: string, cwd: string) => ZernioDecision): HookCallbackMatcher['hooks'][number] =>
  async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {}
    let decision: ZernioDecision
    try {
      decision = decide((input.tool_input ?? {}) as Record<string, unknown>, input.tool_name, input.cwd)
    } catch {
      // Arguments that are too deep to walk, for example. A call that could not be checked does not run.
      decision = { behavior: 'deny', message: 'Madison could not check this call. Send it again with simpler arguments.' }
    }
    if (decision.behavior === 'allow') return {}
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: decision.behavior,
        permissionDecisionReason: decision.message,
      },
    }
  }

/**
 * Hooks, not canUseTool: chats run in bypassPermissions, and only a hook's decision still applies there. The Zernio one is a
 * pattern over every tool of the server: both gateways, and each operation that is a tool of its own. Its `ask` goes to
 * canUseTool: the Allow / Deny card in a chat, the job gate's refusal in a job.
 */
export const ZERNIO_HOOK: HookCallbackMatcher = {
  matcher: `${ZERNIO_TOOL_PREFIX}.*`,
  hooks: [denyThroughHook((input, toolName) => zernioDecision(toolName, input))],
}
/** Claude Code's deny rules for the jobs' folder: its file tools that read (Read, Glob, Grep) and that edit (Write, Edit, NotebookEdit). */
const jobsDenyRules = (jobsDir: string): string[] => ['Read', 'Edit'].flatMap((tool) => [`${tool}(/${jobsDir})`, `${tool}(/${jobsDir}/**)`])

/**
 * Catches a chat's file tools on their way into the jobs' folder (guard.ts jobsFolderDecision): a check for mistakes, not a
 * boundary, because the CLI runs as the folder's owner. The chat's shell commands run as the shell user, which the folder's
 * mode keeps out: that is the boundary.
 */
const jobsFolderHook = (guard: JobsFolderGuard): HookCallbackMatcher => ({
  matcher: FILE_TOOLS_MATCHER,
  hooks: [denyThroughHook((input, toolName, cwd) => jobsFolderDecision(toolName, input, cwd, guard))],
})
/** Keeps the file tools of a chat that an app started in the chat's own folders (app-chats.ts). */
const appChatFilesHook = (guard: OwnFilesGuard): HookCallbackMatcher => ({
  matcher: FILE_TOOLS_MATCHER,
  hooks: [denyThroughHook((input, toolName, cwd) => ownFilesDecision(toolName, input, cwd, guard))],
})
export const SHELL_HOOK: HookCallbackMatcher = {
  matcher: 'Bash',
  hooks: [denyThroughHook((input, _toolName, cwd) => shellDecision(input, cwd))],
}

/**
 * The whole job gate as a hook, on every tool. The job's canUseTool has the same gate, but Claude Code does not ask it
 * about what it approves by itself: documentation hosts (docs.python.org and others) and shell commands that only read
 * (`ls`, `cat`). A hook's deny always applies. It never allows: what it lets pass still meets the CLI's own rules.
 * `passed` hears of each call the gate lets pass (the job's ReadWatch).
 */
export const jobGateHook = (
  log: (toolName: string, input: Record<string, unknown>) => void,
  passed?: (toolName: string, input: Record<string, unknown>) => void,
): HookCallbackMatcher => ({
  hooks: [
    denyThroughHook((input, toolName) => {
      const decision = jobHookDecision(toolName, input)
      if (decision.behavior === 'deny') log(toolName, input)
      else passed?.(toolName, input)
      return decision
    }),
  ],
})

/** In a chat that an app wrote in, a read or a staged ad change has no web address (app-chats.ts). In a scheduled run nobody can answer a card, so a Zernio write that needs one is refused there, and so is a read or a staged ad change with the address of a site that the routine does not name. A hook's deny is stronger than ZERNIO_HOOK's `ask`. */
const zernioRoutineHook = (store: Store, sessionId: string, log: Log): HookCallbackMatcher => ({
  matcher: `${ZERNIO_TOOL_PREFIX}.*`,
  hooks: [
    denyThroughHook((input, toolName) => {
      const unattended = isUnattendedTurn(store, sessionId)
      if (!unattended && !isAppChat(store, sessionId)) return { behavior: 'allow' }
      if (!unattended || zernioDecision(toolName, input).behavior !== 'ask') {
        // A read or a staged ad change whose address Zernio opens: the same sites as the page tools.
        let refused: string | null = null
        for (const host of zernioCallHosts(toolName, input)) if ((refused = siteRefusalOf(store, sessionId, host)) !== null) break
        if (refused === null) return { behavior: 'allow' }
        log(
          `session ${sessionId}: ${toolName} denied ${unattended ? 'in a scheduled run: a site that it does not name' : 'in a chat of an app: it has a web address'}`,
        )
        return { behavior: 'deny', message: isAppChat(store, sessionId) ? zernioNotRun(refused) : zernioSiteRefusal(refused) }
      }
      log(`session ${sessionId}: ${toolName} denied in a scheduled run`)
      return {
        behavior: 'deny',
        message:
          'This Zernio write is not available in a scheduled routine run: nobody is watching to approve it. Say in the summary what you would change, and staff can ask for it in a chat.',
      }
    }),
  ],
})

/**
 * The person's own MCP servers in a chat: a card for `ask`, a refusal for a tool that is off and in a scheduled run (custom-mcp.ts).
 * The proxy has the same rule: this hook is what shows the card.
 */
const customMcpHook = (custom: CustomMcp, sessionId: string): HookCallbackMatcher => ({
  matcher: `mcp__${CUSTOM_PREFIX}.*`,
  hooks: [denyThroughHook((_input, toolName) => custom.decide(sessionId, toolName))],
})

/** Claude Code's own WebFetch in a scheduled run: the same sites as Madison's web_fetch. It gives a redirect to another host back to the model, whose next call comes here. */
export const webFetchRoutineHook = (store: Store, sessionId: string, log: Log): HookCallbackMatcher => ({
  matcher: 'WebFetch',
  hooks: [
    denyThroughHook(({ url }) => {
      const page = webUrl(url)
      const refused = siteRefusalOf(store, sessionId, 'error' in page ? 'This address' : page.url.hostname)
      if (refused === null) return { behavior: 'allow' }
      log(`session ${sessionId}: WebFetch denied: a site that this chat does not open`)
      return { behavior: 'deny', message: refused }
    }),
  ],
})

/** One chat's hooks for the routine and alert writes: staff approve each on a card, a scheduled run is refused (agent-actions.ts). */
export function agentWriteHooks(store: Store, sessionId: string, opts: { hasTarget?: boolean; log?: Log } = {}): HookCallbackMatcher[] {
  return AGENT_WRITE_TOOLS.map((tool) => ({
    matcher: tool,
    hooks: [
      async (input) => {
        if (input.hook_event_name !== 'PreToolUse') return {}
        const { decision, reason } = writeHookDecision(store, sessionId, tool, { hasTarget: opts.hasTarget, input: input.tool_input })
        if (decision === 'deny') opts.log?.(`agent-action: session ${sessionId} ${tool} denied before the card: ${reason}`)
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason } }
      },
    ],
  }))
}

/**
 * Whether the turn that the chat is in has a shell. A scheduled run, which nobody watches, has none, but where the owner turned it on. A
 * chat that an app wrote in never has one.
 */
const hasShell = (cfg: Pick<Config, 'shellInRoutines'>, store: Store, sessionId: string): boolean =>
  !isAppChat(store, sessionId) && (cfg.shellInRoutines || !isUnattendedTurn(store, sessionId))

/** The folders whose files a chat that an app wrote in may open: its own, and where Claude Code keeps its long answers. The live checkout is not one. */
const ownFilesOf = (cfg: Config, cwd: string | undefined): OwnFilesGuard => {
  const home = cfg.agentUser?.home ?? homedir()
  const transcripts = cfg.agentUser ? join(home, '.claude', 'projects') : defaultTranscriptsRoot()
  return { home, own: cwd && cwd !== cfg.agentCwd ? [cwd, transcriptsDirOf(transcripts, cwd)] : [] }
}

/**
 * The options of a run with no shell: Claude Code's own tools are NO_SHELL_TOOLS only, and neither the commands in the text of a skill
 * nor the hooks of the folder (its settings, a skill, an agent file) run. The service's own hooks, which refuse calls, still do. `web` false: a
 * chat that an app wrote in, with no tool for the web either.
 */
const withoutShell = (deny: readonly string[], web: boolean): Pick<Options, 'tools' | 'disallowedTools' | 'settings'> => ({
  tools: web ? NO_SHELL_TOOLS : NO_SHELL_TOOLS.filter((tool) => !WEB_TOOLS.includes(tool)),
  disallowedTools: [...DISALLOWED_TOOLS, ...SHELL_TOOLS, ...WRITE_TOOLS, ...(web ? [] : [...WEB_TOOLS, WEB_FETCH_TOOL_ID])],
  settings: { disableSkillShellExecution: true, disableAllHooks: true, ...(deny.length > 0 ? { permissions: { deny: [...deny] } } : {}) },
})

/**
 * A chat's options: the shared ones, its own madison server (publish_report and the routine
 * and alert tools all go to the chat's own app, like its events), and the write hooks on top of the shared hooks. `cwd`: the
 * folder of the chat, when it is not the live checkout.
 */
export function chatSessionOptions(
  cfg: Config,
  log: Log,
  store: Store,
  sessionId: string,
  servers: Record<string, McpServerConfig> = cfg.mcp.servers,
  cwd?: string,
): Options {
  const base = baseOptions(cfg, log)
  const target = callbackTargetOf(cfg, store.getCallbackApp(sessionId))
  const jobs = jobsDirOf(cfg)
  return {
    ...base,
    // With a user of its own for the shell. The hooks of the folder (its settings, a skill) are off: Claude Code starts one with `args`
    // itself, and not through CLAUDE_CODE_SHELL_PREFIX. The service's own hooks below are callbacks and stay on. The jobs' folder is in
    // Claude Code's own deny rules too (`//` is an absolute path there), beside the hook below. Like the hook, a check for mistakes: the
    // CLI runs as the owner of that folder.
    ...(jobs ? { settings: { disableAllHooks: true, permissions: { deny: jobsDenyRules(jobs) } } } : {}),
    ...(hasShell(cfg, store, sessionId) ? {} : withoutShell(jobs ? jobsDenyRules(jobs) : [], !isAppChat(store, sessionId))),
    ...(cwd ? { cwd } : {}),
    mcpServers: { ...servers, [MADISON_SERVER]: madisonServer({ sessionId, store, actions: { target, log } }) },
    hooks: {
      ...base.hooks,
      PreToolUse: [
        ...(base.hooks?.PreToolUse ?? []),
        zernioRoutineHook(store, sessionId, log),
        webFetchRoutineHook(store, sessionId, log),
        ...agentWriteHooks(store, sessionId, { hasTarget: target !== null, log }),
        ...(cfg.customMcp ? [customMcpHook(cfg.customMcp, sessionId)] : []),
        ...(jobs && cfg.agentUser ? [jobsFolderHook({ jobsDir: jobs, home: cfg.agentUser.home })] : []),
        // Known at the start of the process: only a chat that an app started has a message of one.
        ...(isAppChat(store, sessionId) ? [appChatFilesHook(ownFilesOf(cfg, cwd))] : []),
      ],
    },
  }
}

/** Options shared by chat sessions, jobs and the startup probe. */
export function baseOptions(cfg: Config, log: Log): Options {
  const env = childEnv()
  const onLine = (line: string) => {
    if (seenStderr.has(line)) return
    if (seenStderr.size < 200) seenStderr.add(line)
    log(`claude stderr: ${programLineForLog('claude', line)}`)
  }
  // The SDK gives pieces as they come. A process of the agent user gives lines that are ready for the log (agent-user.ts).
  const lines = new ProgramLines((line) => onLine(programLine(line, keysIn(env), 500)))
  const cwd = liveFolder(cfg)
  return {
    cwd,
    // As the agent user through sudo when AGENT_USER is set (agent-user.ts); its stderr then comes to `onLine` too.
    ...cliLaunch(cfg, onLine, log),
    // Project settings only: keeps ~/.claude/settings.json (hooks, user permissions) out.
    settingSources: ['project'],
    // Strict: only the servers of mcp.ts (apps/server/mcp-servers.json); no .mcp.json, no user servers, no claude.ai connectors.
    strictMcpConfig: true,
    // The configured servers with their real tokens: for `pnpm mcp-status`. Chats, jobs and the probe replace them
    // with mcpServersFor() (mcp-proxy.ts), so the MCP auth proxy applies when it is on; a new caller must do the same.
    mcpServers: { ...cfg.mcp.servers, [MADISON_SERVER]: madisonServer() },
    disallowedTools: DISALLOWED_TOOLS,
    // The in-process tools (render_chart, publish_report, propose_rule, sync_codebase) never need an approval card.
    allowedTools: [...readProjectAllowlist(cwd), ...MADISON_TOOLS],
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    hooks: { PreToolUse: [ZERNIO_HOOK, SHELL_HOOK] },
    env,
    stderr: (piece) => lines.push(piece),
  }
}

/** Asks a freshly started agent process for its MCP servers and throws when anything unexpected is attached. */
export async function assertNoConnectors<T extends { name: string }>(
  q: { mcpServerStatus(): Promise<T[]> },
  expected: readonly string[],
): Promise<T[]> {
  const servers = await q.mcpServerStatus()
  const violation = findConnectorViolation(servers, [], expected)
  if (violation) throw new ConnectorError(violation)
  return servers
}

export class ConnectorError extends Error {}

/** The options of the startup probe: the shared ones, with the given MCP servers. */
function probeOptions(cfg: Config, log: Log, servers: Options['mcpServers']): Options {
  return {
    ...baseOptions(cfg, log),
    mcpServers: { ...servers, [MADISON_SERVER]: madisonServer() },
    permissionMode: 'default',
    persistSession: false,
  }
}

/**
 * The startup check of a Codex install, in place of the CLI's: the same rule on Codex's MCP servers (no tokens spent). Codex
 * reaches each of them, Madison's own included, through the MCP proxy, so the proxy needs its host first (useCodex).
 */
export function probeCodexConnectors(cfg: Config, server: CodexServer): Promise<{ name: string; status: string }[]> {
  return assertNoConnectors({ mcpServerStatus: () => checkCodexServers(server, cfg.agentCwd) }, expectedOnCodex(cfg))
}

/** The startup check of a Gemini install: the CLI starts and is of Madison's version; the same rule on its servers. */
export function probeGeminiConnectors(cfg: Config, host: GeminiHost): Promise<{ name: string; status: string }[]> {
  return assertNoConnectors({ mcpServerStatus: () => host.check() }, expectedServers(cfg))
}

const DEFAULT_MODEL_MS = 5_000

/** The model behind the CLI's own `default`, from the list that it gives at its start. Null when it does not say: nothing may wait for a name. */
export async function defaultModelOf(q: Pick<Query, 'supportedModels'>): Promise<string | null> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), DEFAULT_MODEL_MS)))
  try {
    const models = await Promise.race([q.supportedModels(), late])
    return models?.find(({ value }) => value === 'default')?.resolvedModel ?? null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Startup check: spawns the CLI without sending a prompt (no tokens spent) and inspects its MCP
 * servers. Returns each configured server's status; one that failed to connect is not fatal.
 * `onDefault` gets the model that Claude Code uses when none is chosen, if it names one.
 */
export async function probeConnectors(cfg: Config, log: Log, onDefault?: (model: string) => void): Promise<McpServerStatus[]> {
  const input = new InputQueue<SDKUserMessage>()
  const expected = expectedServers(cfg)
  const mcp = mcpServersFor(cfg, { kind: 'probe' })
  let q: Query
  try {
    q = query({ prompt: input, options: probeOptions(cfg, log, mcp.servers) })
  } catch (err) {
    mcp.release()
    throw err
  }
  try {
    const servers = await assertNoConnectors(q, expected)
    if (onDefault) {
      const model = await defaultModelOf(q)
      if (model) onDefault(model)
    }
    return servers
  } finally {
    input.end()
    q.close()
    mcp.release()
  }
}

const toMode = (mode: string): PermissionMode => (mode === 'plan' ? 'plan' : 'default')

/** The questions of the card, as the web app stores them: an answer names its question by the text. */
function toQuestions(input: Record<string, unknown>): QuestionSpec[] {
  const raw = Array.isArray(input.questions) ? input.questions : []
  const questions = raw.map((q: any) => ({
    question: String(q?.question ?? ''),
    header: String(q?.header ?? ''),
    multiSelect: q?.multiSelect === true,
    options: (Array.isArray(q?.options) ? q.options : []).map((o: any) => ({
      label: String(o?.label ?? ''),
      description: String(o?.description ?? ''),
    })),
  }))
  return storable(questions)
}

/** Results of one held turn add up: what it cost and used across them, and the last answer it gave. */
function mergeDetails(held: TurnDetails | null, next: TurnDetails): TurnDetails {
  if (!held) return next
  return {
    result: next.result || held.result,
    numTurns: held.numTurns + next.numTurns,
    durationMs: held.durationMs + next.durationMs,
    costUsd: held.costUsd + next.costUsd,
    usage: {
      inputTokens: held.usage.inputTokens + next.usage.inputTokens,
      outputTokens: held.usage.outputTokens + next.usage.outputTokens,
    },
  }
}

/**
 * Owns the live agent processes: one per live session (runtime/types.ts), a cap on how many run at once, a FIFO queue
 * for the rest, and the mapping from agent events to contract events.
 */
export class SessionManager {
  private store: Store
  private cfg: Config
  private log: Log
  private live = new Map<string, Live>()
  private queue: QueueEntry[] = []
  private jobSlots = 0
  private roomTimer: NodeJS.Timeout | null = null
  registry: RequestRegistry
  /** One git worktree per conversation, where Madison's knowledge edits wait for approval. */
  workspaces: WorkspaceStore
  private purgeTimer: NodeJS.Timeout | null = null
  /** Sessions being purged right now, with their purge: a restore of one is refused, a second purge waits for it. */
  private purging = new Map<string, Promise<void>>()
  /** The images of the chats, on this computer; null where they are not kept (not self-hosted). main.ts sets it. */
  images: ChatImages | null = null
  /** The Codex runtime, when the install runs on Codex (main.ts): new chats start on it. */
  private codex: { server: CodexServer; imageDir: string } | null = null
  /** The Gemini runtime, when the install runs on Gemini (main.ts): new chats start on it. */
  private gemini: GeminiHost | null = null
  /** Codex on OpenRouter, in an app-server of its own (runtime/openrouter.ts), once it was started. */
  private openrouter: { server: CodexServer; imageDir: string } | null = null
  /**
   * The runtime of new chats and jobs (runtime/switch.ts: the provider that runs, from MADISON_PROVIDER or the page). Null
   * before the switch sets it: Codex when it was started, else Gemini when it was, else Claude. A runtime that stops being the
   * one for new work stays for the chats that run on it.
   */
  private newRuntime: Runtime | null = null
  /**
   * After Codex refused a chat's or a job's sign-in (main.ts: CodexLoginWatch.refused, for /health and the page's gate), and
   * after a turn worked (CodexLoginWatch.worked clears a refusal). Each gets the id of the access its turn started on
   * (`codexAccessId`), so a turn that ran while the key changed says nothing of the new one.
   */
  codexRefused: (access: string | null) => void = () => {}
  codexWorked: (access: string | null) => void = () => {}
  codexAccessId: () => string | null = () => null
  codexAccessKind: () => 'key' | 'login' = () => 'login'
  /** What the last call with each API key ended in, for Settings (main.ts sets it). The jobs tell it too. */
  lastCalls: LastCalls | null = null
  /** The model that the settings fix for a provider (main.ts): it wins over the choice of a chat. */
  settingsModel: (provider: Runtime) => string | null = () => null
  /** A chat started on Claude with no model asked for: the one that Claude Code took (main.ts). */
  onClaudeDefault: (model: string) => void = () => {}
  private jobFolders = new Map<string, BrainFolder>()
  private login: LoginWatch | null

  constructor(store: Store, cfg: Config, log: Log, workspaces?: WorkspaceStore, login: LoginWatch | null = null) {
    this.login = login
    this.store = store
    this.cfg = cfg
    this.log = log
    openToShell(workFoldersOf(cfg))
    // With an agent user, or defaults under a company folder (overlay.ts), its workspaces are its own folders, and the service's git works in private copies (agent-workspaces.ts).
    this.workspaces =
      workspaces ??
      (cfg.agentUser || cfg.overlay ? agentWorkspaces(cfg, cfg.agentUser, log) : new Workspaces(cfg.agentCwd, cfg.worktreesDir, { log }))
    this.registry = new RequestRegistry((sessionId, requestId, resolution) => this.onRequestSettled(sessionId, requestId, resolution))
    // BYPASS_PERMISSIONS=false: the other agent programs ask on a card before each call, but for what Claude Code may call
    // without one (its allowedTools below).
    if (cfg.workMode === 'default') cfg.mcpProxy?.askBeforeCalls(() => [...readProjectAllowlist(cfg.agentCwd), ...MADISON_TOOLS])
  }

  /** New agent conversations run on Codex from now on; a chat keeps the runtime its conversation started on. */
  useCodex(codex: { server: CodexServer; imageDir: string } | null): void {
    this.codex = codex
    // Codex's tool calls reach Madison's tools and the Allow card through the proxy.
    if (codex) this.cfg.mcpProxy?.setHost(this.proxyHost())
    if (codex) removeLeftImages(codex.imageDir)
  }

  /** Codex on OpenRouter, for the chats and the new work on it; null when it closes. */
  useOpenRouter(openrouter: { server: CodexServer; imageDir: string } | null): void {
    this.openrouter = openrouter
    if (openrouter) this.cfg.mcpProxy?.setHost(this.proxyHost())
    if (openrouter) removeLeftImages(openrouter.imageDir)
  }

  /** The Gemini runtime while Gemini is the runtime of new work: jobs, titles and drafts run on it then. */
  get geminiHost(): GeminiHost | null {
    return this.forNew() === 'gemini' ? this.gemini : null
  }

  /** The runtime of new chats and jobs from now on; started runtimes stay for the chats that run on them. */
  setNewRuntime(runtime: Runtime): void {
    this.newRuntime = runtime
  }

  /** The runtime of new chats and jobs: the one set, else the one of the started runtimes (see newRuntime). */
  private forNew(): Runtime {
    if (this.newRuntime) return this.newRuntime
    return this.codex ? 'codex' : this.gemini ? 'gemini' : 'claude'
  }

  /** New agent conversations run on Gemini from now on; a chat keeps the runtime its conversation started on. */
  useGemini(gemini: GeminiHost | null): void {
    this.gemini = gemini
    // Gemini's tool calls reach Madison's tools and the Allow card through the proxy.
    if (gemini) this.cfg.mcpProxy?.setHost(this.proxyHost())
  }

  /** What the MCP proxy needs from the chats for another agent's calls (mcp-proxy.ts ProxyHost). */
  private proxyHost(): ProxyHost {
    return {
      chat: (sessionId) => {
        const session = this.store.getSession(sessionId)
        if (!session || session.status === 'closed') return null
        const target = callbackTargetOf(this.cfg, this.store.getCallbackApp(sessionId))
        return { sessionId, store: this.store, actions: { target, log: this.log } }
      },
      ask: (call) => this.askForCall(call),
      folder: (scope) => (scope.kind === 'chat' ? this.chatFolder(scope.sessionId) : (this.jobFolders.get(scope.jobId) ?? null)),
    }
  }

  /**
   * Where a Codex chat's file tools read and write: its own worktree, as the agent user when there is one (the shell user
   * when it shares the workspaces, agent-user.ts agentRun). None when it works in the live checkout. Jobs on Codex get
   * theirs with the job runner.
   */
  private chatFolder(sessionId: string): BrainFolder | null {
    const live = this.live.get(sessionId)
    if (!live || live.cwd === this.cfg.agentCwd) return null
    return this.brainFolder(live.cwd, true)
  }

  /**
   * The file tools' view of `dir`: as the agent user when there is one (the shell user when it shares the workspaces,
   * agent-user.ts agentRun); this service's own reads and writes without an agent user. A job's workspace in the jobs'
   * folder (jobsDirOf), which the shell user cannot enter, is reached as the agent user (agent-user.ts brainRuns).
   */
  brainFolder(dir: string, writable: boolean): BrainFolder {
    const agent = this.cfg.agentUser
    if (!agent) return { dir, files: localBrainFiles(), writable }
    const { run, topRun } = brainRuns(agent, dir, jobsDirOf(this.cfg))
    return { dir, files: scriptBrainFiles(run, topRun), writable }
  }

  /** The file tools' folder of a job that runs on Codex (jobs.ts), while it runs; null when it ends. */
  setJobFolder(jobId: string, folder: BrainFolder | null): void {
    if (folder) this.jobFolders.set(jobId, folder)
    else this.jobFolders.delete(jobId)
  }

  /** The Codex app-server that new work runs on, of OpenAI or of OpenRouter (`company`): jobs, titles and drafts run on it then. */
  get codexServer(): CodexServer | null {
    const runtime = this.forNew()
    if (runtime === 'openrouter') return this.openrouter?.server ?? null
    return runtime === 'codex' ? (this.codex?.server ?? null) : null
  }

  /** Shows a card in the chat. That of a call says whom the call acts for, as the web app has it after the Allow (`lastWords`). */
  private openCard(sessionId: string, request: AgentRequest): void {
    const actsFor = request.kind === 'permission' ? { actsFor: this.store.lastWords(sessionId)?.person ?? null } : {}
    this.store.append(sessionId, 'request.opened', { ...request, ...actsFor })
  }

  /** The Allow / Deny card of a call held in the proxy: as canUseTool's, under the call's own toolUseId. */
  private async askForCall(call: HeldCall): Promise<{ allow: true } | { allow: false; message?: string }> {
    const live = this.live.get(call.sessionId)
    if (!live || !live.turnActive || live.interrupted || call.signal.aborted) return { allow: false, message: 'No active turn.' }
    const requestId = randomBytes(12).toString('hex')
    const request: AgentRequest = { requestId, kind: 'permission', toolUseId: call.toolUseId, toolName: call.toolName, input: call.input }
    this.store.insertRequest(call.sessionId, request)
    this.openCard(call.sessionId, request)
    this.setStatus(call.sessionId, 'waiting')
    const resolution = await this.registry.open(call.sessionId, requestId, call.signal)
    // The proxy can end a card without an answer (its time limit, Stop): the agent goes on working.
    const still = this.live.get(call.sessionId)
    if (still?.turnActive && this.registry.openCount(call.sessionId) === 0) this.setStatus(call.sessionId, 'running')
    if (resolution.type === 'cancelled') return { allow: false, message: 'The user interrupted before answering.' }
    const reply = resolution.reply
    if (reply.kind !== 'permission') return { allow: false }
    if (reply.decision === 'allow') return { allow: true }
    const reason = reply.message?.trim()
    // Only this part of the refusal is looked for in the step's result: a CLI can write the reason in another way (as JSON).
    still?.declined?.add(REFUSED_ON_CARD)
    return { allow: false, message: reason ? `${REFUSED_ON_CARD}: ${reason}` : `${REFUSED_ON_CARD}.` }
  }

  /** Whether the chat's next process runs on Codex: its conversation did, or it has none yet and a person chose Codex for it, or Codex is on. */
  private onCodex(session: Pick<Session, 'sdkSessionId' | 'provider'>): boolean {
    if (session.sdkSessionId) return isCodexConversation(session.sdkSessionId)
    return session.provider ? session.provider === 'codex' : this.codex !== null && this.forNew() === 'codex'
  }

  /** The same for Gemini. */
  private onGemini(session: Pick<Session, 'sdkSessionId' | 'provider'>): boolean {
    if (session.sdkSessionId) return isGeminiConversation(session.sdkSessionId)
    return session.provider ? session.provider === 'gemini' : this.gemini !== null && this.forNew() === 'gemini'
  }

  /** The same for OpenRouter. */
  private onOpenRouter(session: Pick<Session, 'sdkSessionId' | 'provider'>): boolean {
    if (session.sdkSessionId) return isOpenRouterConversation(session.sdkSessionId)
    return session.provider ? session.provider === 'openrouter' : this.openrouter !== null && this.forNew() === 'openrouter'
  }

  /**
   * The model of this chat on `runtime`: the one that was chosen for it (null: the provider's default), else `ofService`, the one of new work.
   * A model of the settings wins, and `ofService` is that one then.
   */
  private modelOf(session: Pick<Session, 'provider' | 'model'>, runtime: Runtime, ofService: string | null): string | null {
    if (session.provider) return session.provider === runtime && !this.settingsModel(runtime) ? session.model : ofService
    // A chat that was made with a model and no provider: a model for Claude is no model of another one.
    const ofRuntime = runtime === 'claude' || (runtime === 'codex' && !/^claude/i.test(session.model ?? ''))
    return (ofRuntime ? session.model : null) ?? ofService
  }

  get liveCount(): number {
    return this.live.size
  }

  get queuedTurns(): number {
    return this.queue.filter((e) => e.sessionId !== null).length
  }

  // ---- startup recovery

  /** Turns that were in flight when the service last stopped can never finish: close them out. */
  recover(): void {
    for (const session of this.store.listSessionsByStatus(['running', 'waiting', 'queued'])) {
      for (const request of this.store.openRequests(session.id)) {
        this.store.closeRequest(request.requestId)
        this.store.append(session.id, 'request.resolved', {
          requestId: request.requestId,
          kind: request.kind,
          resolution: { cancelled: true, reason: 'restart' },
          resolvedBy: null,
        })
      }
      this.store.append(session.id, 'error', {
        code: NOTICE,
        message: 'Madison restarted during this turn, so it stopped. Send your message again.',
      })
      this.emitTurnCompleted(session.id, 'error', 0)
      this.setStatus(session.id, 'idle')
    }
  }

  // ---- slots and queue

  private acquireSlot(): boolean {
    if (this.live.size + this.jobSlots < this.cfg.maxLiveSessions) return true
    let victim: Live | null = null
    for (const l of this.live.values()) {
      if (!l.turnActive && (!victim || l.idleSince < victim.idleSince)) victim = l
    }
    if (!victim) return false
    this.destroyLive(victim)
    return true
  }

  private drainQueue(): void {
    while (this.queue.length > 0 && this.acquireSlot()) this.queue.shift()!.run()
    this.makeRoom()
  }

  /**
   * While something waits for a place: the cards of the chat that waited longest end, when the newest of them is older than
   * CARD_KEEPS_PLACE_MS. One chat for each thing that waits. The agent is told that nobody answered, and its turn ends in the normal way:
   * a turn that works is never stopped here, and what the chat staged stays staged. A chat with work in the background keeps its
   * cards: its place would not come free.
   */
  private makeRoom(): void {
    if (this.roomTimer) clearTimeout(this.roomTimer)
    this.roomTimer = null
    if (this.queue.length === 0) return
    const active = [...this.live.values()].filter((l) => l.turnActive)
    const waiting = active
      .flatMap((live) => {
        const since = this.registry.waitingSince(live.sessionId)
        if (since !== null) live.makesRoom = false // It asked again.
        if (live.subagents.backgroundRunning() > 0) return []
        return since !== null && Date.now() - since > CARD_KEEPS_PLACE_MS ? [{ live, since }] : []
      })
      .sort((a, b) => a.since - b.since)
    const coming = active.filter((l) => l.makesRoom).length
    for (const { live } of waiting.slice(0, Math.max(0, this.queue.length - coming))) {
      this.log(`session ${live.sessionId}: nobody answered its card, and another chat or job waits for a place`)
      live.makesRoom = true
      this.registry.cancelAll(live.sessionId, 'expired')
    }
    this.roomTimer = setTimeout(() => this.drainQueue(), ROOM_CHECK_MS)
    this.roomTimer.unref()
  }

  /** Runs `fn` when a slot is free (jobs share the cap with chat sessions). */
  withSlot(fn: () => Promise<void>): void {
    const run = () => {
      this.jobSlots++
      fn()
        .catch((err) => this.log(`job slot error: ${(err as Error).message}`))
        .finally(() => {
          this.jobSlots--
          this.drainQueue()
        })
    }
    if (this.queue.length === 0 && this.acquireSlot()) run()
    else {
      this.queue.push({ sessionId: null, run })
      this.makeRoom()
    }
  }

  // ---- turns

  /** Starts a turn for a user message that is already in the event log. */
  submit(sessionId: string, turn: UserTurn): void {
    // Each message of a chat goes through here, whoever wrote it. The title of the chat is a short turn of its own (`shortTurn`).
    const message = isAppChat(this.store, sessionId) ? { ...turn, text: withoutFileMentions(turn.text) } : turn
    // An open Codex chat looks at the login file before it is chosen: a new sign-in renews it first (main.ts onLoginFile), so
    // this turn starts on a new app-server, not on one that may keep the old tokens.
    if (this.live.get(sessionId)?.runtime === 'codex') this.codexAccessId()
    let live = this.live.get(sessionId)
    // The tools and the model of a process are fixed at its start: a scheduled run in a chat that staff write in, and the message of staff
    // after it, each go on with the whole conversation in a process of their own. So does the first message on another model (setModel).
    const otherShell = live?.shell !== undefined && live.shell !== hasShell(this.cfg, this.store, sessionId)
    const otherServers = live?.forRun !== undefined && live.forRun !== isUnattendedTurn(this.store, sessionId)
    if (live && !live.turnActive && (live.outdated || otherShell || otherServers)) {
      this.destroyLive(live)
      live = undefined
    }
    this.cfg.customMcp?.turnStarted(sessionId)
    if (live) return this.beginTurn(live, message)
    const launch = () => {
      const session = this.store.getSession(sessionId)
      if (!session || session.status === 'closed') return
      this.beginTurn(this.createLive(session), message)
    }
    if (this.queue.length === 0 && this.acquireSlot()) launch()
    else {
      this.queue.push({ sessionId, run: launch })
      this.setStatus(sessionId, 'queued')
      this.makeRoom()
    }
  }

  private beginTurn(live: Live, message: UserTurn): void {
    if (live.idleTimer) clearTimeout(live.idleTimer)
    live.idleTimer = null
    live.turnActive = true
    live.makesRoom = false
    live.turnStartedAt = Date.now()
    live.interrupted = false
    live.loginRefused = false
    live.modelError = null
    live.unanswered = message
    live.declined = new Set()
    if (live.runtime === 'codex') Object.assign(live, { codexAccess: this.codexAccessId(), codexKind: this.codexAccessKind() })
    live.keyCall = this.lastCalls?.start(live.runtime ?? 'claude')
    live.subagents.startTurn()
    this.setStatus(live.sessionId, 'running')
    // Background subagents from the turn before still run: the new turn shows them from its start.
    if (!live.subagents.isEmpty()) this.publishSubagents(live)
    live.ready.then(
      () => {
        if (live.closed || !live.turnActive) return
        // Stopped while the process started: nothing is sent.
        if (live.interrupted) {
          // Only a message would end such a process: the next one takes a new process.
          if (live.proc.unopened?.()) live.outdated = true
          this.finishTurn(live, 'interrupted')
        } else live.proc.send(message)
      },
      (err: Error) => {
        if (live.closed) return
        this.failTurn(live, 'could not start the agent', err, err instanceof ConnectorError ? CONNECTOR_REFUSED : AGENT_NOT_STARTED)
      },
    )
  }

  /** The person's own MCP servers for a chat's process: none in a scheduled run, where nobody answers a card. */
  private customServers(sessionId: string): { custom: Record<string, McpServerConfig>; forRun?: boolean } {
    if (!this.cfg.customMcp) return { custom: {} }
    const forRun = isUnattendedTurn(this.store, sessionId)
    return { custom: forRun ? {} : this.cfg.customMcp.configs(), forRun }
  }

  private createLive(session: Session): Live {
    let cwd = this.cfg.agentCwd
    try {
      cwd = this.workspaces.ensure(session.id)
    } catch (err) {
      this.log(`session ${session.id}: no worktree, working in the live checkout: ${(err as Error).message.split('\n')[0]}`)
    }
    // A chat stays on the runtime it started on: its stored conversation says which.
    if (this.onCodex(session)) return this.createCodexLive(session, cwd, 'codex')
    if (this.onOpenRouter(session)) return this.createCodexLive(session, cwd, 'openrouter')
    if (this.onGemini(session)) return this.createGeminiLive(session, cwd)
    const model = this.modelOf(session, 'claude', this.cfg.defaultModel)
    const resume = resumeOptions({ sdkSessionId: session.sdkSessionId, resumeAt: this.store.getResumeAt(session.id) })
    // Through the MCP auth proxy when it is on: a key for this process only, released when it closes (destroyLive), or
    // here when the process does not start.
    const { custom, forRun } = this.customServers(session.id)
    const expected = [...expectedServers(this.cfg), ...Object.keys(custom)]
    const mcp = mcpServersFor(this.cfg, { kind: 'chat', sessionId: session.id }, custom)
    let proc: AgentProcess
    try {
      const options: Options = {
        ...chatSessionOptions(this.cfg, this.log, this.store, session.id, mcp.servers, cwd),
        permissionMode: this.cliMode(session.permissionMode),
        // Needed to switch into bypassPermissions later, e.g. when a session leaves plan mode.
        allowDangerouslySkipPermissions: this.cfg.workMode === 'bypassPermissions',
        includePartialMessages: true,
        // The CLI then says when its session is idle: after its last result, background subagents included.
        env: { ...childEnv(), CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' },
        canUseTool: (toolName, toolInput, opts) => this.canUseTool(session.id, toolName, toolInput, opts.toolUseID, opts.signal),
      }
      if (model) options.model = model
      Object.assign(options, resume)
      proc = claudeProcess(options, (type, err) => this.log(`session ${session.id}: failed to handle ${type}: ${err.stack}`))
    } catch (err) {
      mcp.release()
      throw err
    }
    const live = this.startLive(
      session,
      proc,
      cwd,
      mcp.release,
      expected,
      resume.forkSession === true,
      'claude',
      resume.resumeSessionAt
        ? ` (resume ${resume.resume} at ${resume.resumeSessionAt}, forked)`
        : resume.resume
          ? ` (resume ${resume.resume})`
          : '',
    )
    live.byDefault = !model
    live.shell = hasShell(this.cfg, this.store, session.id)
    live.forRun = forRun
    return live
  }

  /** A chat on Codex: a thread of the install's one app-server, its tools through the MCP proxy only. */
  private createCodexLive(session: Session, cwd: string, runtime: 'codex' | 'openrouter'): Live {
    const codex = this[runtime]
    const name = runtime === 'codex' ? 'Codex' : 'OpenRouter'
    const { forRun } = this.customServers(session.id)
    // Also in a scheduled run: one that Codex still names there is no reason to stop the run, as the proxy refuses its calls.
    const expected = expectedOnCodex(this.cfg)
    if (!codex) {
      const proc = unavailableProcess(`This chat ran on ${name}, and ${name} does not run in this Madison now. Start a new chat.`)
      return this.startLive(session, proc, cwd, () => {}, expected, false, runtime, ` (not available: ${name} does not run)`)
    }
    // Plan mode is Claude Code's.
    if (session.permissionMode === 'plan') this.syncMode(session.id, 'default')
    const resumeAt = this.store.getResumeAt(session.id)
    const resume = session.sdkSessionId ? { conversationId: session.sdkSessionId, lastTurnId: resumeAt } : null
    const proc = codexProcess(codex.server, {
      scope: { kind: 'chat', sessionId: session.id },
      cwd,
      // Codex's own default is a model of OpenAI: Madison names the default of OpenRouter itself.
      model: this.modelOf(session, runtime, codex.server.opts.model) ?? (runtime === 'openrouter' ? OPENROUTER_DEFAULT_MODEL : null),
      baseInstructions: codexInstructions(cwd),
      forRun,
      resume,
      onConversation: (id, endpoint) => this.keepConversation(session.id, id, openRouterHost(endpoint)),
      // OpenRouter was a custom endpoint before it was a provider here: the history of a chat from there goes to no other company.
      refuses: (id, endpoint) => {
        const ranAt = this.store.openRouterHostOf(id)
        return ranAt !== null && ranAt !== openRouterHost(endpoint) && openRouterWasOn(process.env, this.cfg.dataDir)
          ? 'This chat ran at a model service that Madison does not use now, or does not know. Start a new chat.'
          : null
      },
      ask: (questions, signal) => this.askCodexQuestions(session.id, questions, signal),
      imageDir: codex.imageDir,
      log: this.log,
    })
    const live = this.startLive(
      session,
      proc,
      cwd,
      () => {},
      expected,
      !!resume?.lastTurnId,
      runtime,
      resume ? ` (resume ${resume.conversationId}${resumeAt ? ` at ${resumeAt}, forked` : ''})` : '',
    )
    live.forRun = forRun
    return live
  }

  /**
   * A chat on Gemini: a session of the install's one Gemini CLI, its tools through the MCP proxy only, under a key and a
   * thread of its own (geminiMcp): a write that needs staff's Allow waits in the proxy for this chat's card (askForCall).
   */
  private createGeminiLive(session: Session, cwd: string): Live {
    const gemini = this.gemini
    const { custom, forRun } = this.customServers(session.id)
    const expected = [...expectedServers(this.cfg), ...Object.keys(custom)]
    if (!gemini) {
      const proc = unavailableProcess('This chat ran on Gemini, and this Madison does not run on Gemini now. Start a new chat.')
      return this.startLive(
        session,
        proc,
        cwd,
        () => {},
        expected,
        false,
        'gemini',
        ' (not available: this Madison does not run on Gemini)',
      )
    }
    const proxy = this.cfg.mcpProxy
    if (!proxy) {
      const proc = unavailableProcess('Gemini runs only through the MCP proxy, and it is off.')
      return this.startLive(session, proc, cwd, () => {}, expected, false, 'gemini', ' (not available: no MCP proxy)')
    }
    // Plan mode is Claude Code's.
    if (session.permissionMode === 'plan') this.syncMode(session.id, 'default')
    // A Gemini session cannot be resumed up to an earlier message: a rewind goes back to the start only (rewind).
    if (this.store.getResumeAt(session.id)) this.store.setResumeAt(session.id, null)
    // The process releases the key when it ends (geminiProcess); it also does when it cannot start.
    let proc: AgentProcess
    try {
      const mcp = geminiMcp(proxy, { ...this.cfg.mcp.servers, ...custom }, { kind: 'chat', sessionId: session.id })
      proc = geminiProcess(gemini, {
        mcp,
        resumeId: session.sdkSessionId,
        // Null: the model that the CLI has, for a chat that follows the service. Madison names the default of Gemini itself.
        model: session.provider ? (this.modelOf(session, 'gemini', gemini.model) ?? GEMINI_DEFAULT_MODEL) : null,
        onConversation: (id) => this.keepConversation(session.id, id),
      })
    } catch (err) {
      // Its text can name folders of this computer: the log has it, the chat a short reason.
      this.log(`session ${session.id}: the Gemini CLI did not start: ${(err as Error).message}`)
      proc = unavailableProcess('The Gemini CLI could not start on the agent service. The person who runs Madison finds why in its log.')
    }
    const live = this.startLive(
      session,
      proc,
      cwd,
      () => {},
      expected,
      false,
      'gemini',
      session.sdkSessionId ? ` (resume ${session.sdkSessionId})` : '',
    )
    live.forRun = forRun
    return live
  }

  private startLive(
    session: Session,
    proc: AgentProcess,
    cwd: string,
    releaseMcp: () => void,
    expected: string[],
    rewinding: boolean,
    runtime: Runtime,
    resumed: string,
  ): Live {
    const live: Live = {
      sessionId: session.id,
      proc,
      runtime,
      releaseMcp,
      feature: featureStart(),
      expectedServers: expected,
      ready: Promise.resolve(),
      turnActive: false,
      turnStartedAt: Date.now(),
      interrupted: false,
      initSent: false,
      mcpStatus: '',
      closed: false,
      currentMessageId: null,
      idleTimer: null,
      interruptTimer: null,
      idleSince: Date.now(),
      cwd,
      rewinding,
      subagents: new SubagentTracker(),
      held: null,
      heldTimer: null,
      cliState: null,
      heldAnswering: false,
    }
    // Before the first turn the worktree catches up with main (other conversations' approved learnings) and the
    // app-code mirror with its origin; a mirror that is missing or mid-clone is logged, never a reason to fail.
    live.ready = assertNoConnectors(proc, expected).then(() =>
      Promise.all([
        cwd === this.cfg.agentCwd ? undefined : this.workspaces.sync(session.id),
        codebase()
          ?.sync()
          .catch((err: Error) => this.log(`session ${session.id}: codebase not synced: ${err.message}`)),
      ]).then(() => undefined),
    )
    live.ready.catch(() => {})
    this.live.set(session.id, live)
    void this.pump(live)
    this.log(`session ${session.id}: started ${RUNTIME_NAME[runtime]}${resumed}`)
    return live
  }

  private async pump(live: Live): Promise<void> {
    try {
      for await (const events of live.proc) {
        if (live.closed) break
        try {
          for (const event of events) this.onEvent(live, event)
        } catch (err) {
          this.log(`session ${live.sessionId}: failed to handle ${events.at(-1)?.type}: ${(err as Error).stack}`)
        }
      }
      if (!live.closed && live.turnActive) this.failTurn(live, 'the agent process ended before the turn finished', null)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      // A failed turn is logged with its error id (failTurn).
      if (live.closed || !live.turnActive) {
        const logged = errorForLog(err, undefined, maskForLog)
        this.log(`session ${live.sessionId}: stream error: ${keyErrorForLog(live.runtime ?? 'claude', { text: logged }) ?? logged}`)
      }
      if (!live.closed) {
        this.forgetMissingConversation(live.sessionId, message)
        this.abandonRewind(live, message)
        if (live.turnActive) this.failTurn(live, 'the agent process failed', err)
      }
    } finally {
      if (this.live.get(live.sessionId) === live) this.closeLive(live.sessionId)
    }
  }

  /** A resume id the CLI no longer has would brick the session; drop it so the next turn starts fresh. */
  private forgetMissingConversation(sessionId: string, text: string): void {
    if (!/no conversation found/i.test(text)) return
    this.store.updateSession(sessionId, { sdkSessionId: null })
    this.store.setChainPoint(sessionId, CONVERSATION_START)
    this.store.setResumeAt(sessionId, null)
    this.store.forgetRewindUndo(sessionId)
    this.store.append(sessionId, 'error', {
      code: NOTICE,
      message: 'Madison could not open the saved conversation again. Your next message starts a new one, without what was said before.',
    })
  }

  /**
   * A forked resume that failed before the process reported its session would fail the same way every turn: the chat
   * goes back to the conversation as it stood before the edit, and says so. A conversation that is gone was already
   * reported and reset by forgetMissingConversation.
   */
  private abandonRewind(live: Live, reason: string, chatOver = false): void {
    if (!live.rewinding) return
    live.rewinding = false
    if (/no conversation found/i.test(reason)) return this.store.forgetRewindUndo(live.sessionId)
    if (!this.store.undoRewind(live.sessionId)) this.store.setResumeAt(live.sessionId, null)
    if (live.onceMore || chatOver) return
    this.report(live.sessionId, 'a rewind failed', reason, {
      logged: modelErrorForLog(live.runtime ?? 'claude', reason),
      text: 'Madison could not go back to the edited message. The next message continues the conversation as it was before the edit, the removed messages included.',
    })
  }

  private onEvent(live: Live, ev: AgentEvent): void {
    const id = live.sessionId
    switch (ev.type) {
      case 'activity': {
        // A held turn whose main thread writes again is not quiet: the quiet limit waits for its next result.
        if (live.held) {
          live.heldAnswering = true
          this.checkHeld(live)
        }
        return
      }
      case 'init': {
        this.store.updateSession(id, { sdkSessionId: ev.conversationId })
        // A fork reports its new session here: the rewind is done, and later processes resume this session whole.
        if (live.rewinding) {
          live.rewinding = false
          this.store.setResumeAt(id, null)
        }
        // Any start, forked or fresh, takes up a pending rewind: there is nothing left to undo.
        this.store.forgetRewindUndo(id)
        const violation = findConnectorViolation(ev.mcpServers, ev.tools, live.expectedServers)
        if (violation) {
          this.failTurn(live, 'blocked', violation, CONNECTOR_REFUSED)
          return
        }
        if (!live.initSent) {
          live.initSent = true
          if (live.byDefault && ev.model) this.onClaudeDefault(ev.model)
          const mcpServers = mcpSummary(ev.mcpServers)
          live.mcpStatus = JSON.stringify(mcpServers)
          this.store.append(id, 'session.init', {
            sdkSessionId: ev.conversationId,
            model: ev.model,
            permissionMode: toMode(ev.permissionMode),
            tools: ev.tools,
            mcpServers,
          })
        }
        this.syncMode(id, ev.permissionMode)
        return
      }
      case 'compacted':
        // The summary replaces what came before: a later resume cannot start inside it.
        this.store.setCompactedSeq(id, this.store.getSession(id)?.lastSeq ?? 0)
        return
      case 'mode':
        this.syncMode(id, ev.permissionMode)
        return
      case 'subagent':
        if (live.subagents.apply(ev.update) && live.turnActive) this.publishSubagents(live)
        this.checkHeld(live)
        return
      case 'state':
        live.cliState = ev.state
        // The authoritative end of a turn held open: the last result is out and no background subagent runs.
        if (ev.state === 'idle' && live.held && live.turnActive) this.finishTurn(live, live.interrupted ? 'interrupted' : 'success')
        return
      case 'message.start':
        live.currentMessageId = ev.messageId
        return
      case 'text.delta':
        this.store.publishEphemeral(id, 'assistant.delta', { messageId: live.currentMessageId ?? '', text: ev.text })
        return
      case 'assistant': {
        this.store.setChainPoint(id, ev.chainPoint)
        // The message is the agent's own "Please log in" text: the result that follows ends the turn (below).
        if (ev.loginRefused) {
          live.loginRefused = true
          return
        }
        if (ev.modelError) live.modelError = ev.modelError
        if (ev.content.length > 0) live.unanswered = null
        if (ev.content.length > 0) this.store.append(id, 'assistant.message', { messageId: ev.messageId, content: ev.content })
        return
      }
      case 'tool.results': {
        if (ev.chainPoint) this.store.setChainPoint(id, ev.chainPoint)
        for (const r of ev.results)
          this.store.append(id, 'tool.result', {
            toolUseId: r.toolUseId,
            content: r.isError ? this.failedStep(live, r) : r.content,
            isError: r.isError,
          })
        return
      }
      case 'result': {
        if (!live.turnActive) return
        const m = ev.result
        const status = live.interrupted ? 'interrupted' : m.ok ? 'success' : 'error'
        const loginRefused = status === 'error' && live.loginRefused === true
        // The login watch is Claude Code's: a Codex or Gemini result says nothing about it.
        const claude = (live.runtime ?? 'claude') === 'claude'
        if (m.ok && claude) this.login?.worked()
        if (loginRefused && live.runtime === 'codex') this.codexRefused(live.codexAccess ?? null)
        if (m.ok && live.runtime === 'codex') this.codexWorked(live.codexAccess ?? null)
        if (status === 'success') live.keyCall?.worked()
        // The text of a refused login does not always say that it was refused: the type does.
        const failure = { type: loginRefused ? 'authentication_failed' : live.modelError, text: String(m.error) }
        if (status === 'error' && !m.ownWords) live.keyCall?.failed(failure)
        if (loginRefused && !claude)
          this.store.append(id, 'error', {
            code: NOTICE,
            message:
              live.runtime === 'gemini'
                ? GEMINI_LOGIN_MESSAGE
                : live.runtime === 'openrouter'
                  ? OPENROUTER_LOGIN_MESSAGE
                  : CODEX_LOGIN_MESSAGE,
            kind: live.runtime === 'codex' ? (live.codexKind ?? 'login') : 'key',
            provider: live.runtime,
          })
        else if (loginRefused && this.newChatRuntime() !== 'claude' && isUnattendedTurn(this.store, id)) this.claudeChatUnattended(id)
        else if (loginRefused) this.loginNeeded(id)
        else if (status === 'error') {
          const detail = failure.text
          const leftOut = claude && noteRefusedFeature(detail, live.feature, this.log)
          if (leftOut && this.sendOnceMore(live)) return
          this.report(
            id,
            'the turn ended with an error',
            detail,
            // The next message goes without what was refused: to send it again is all that the person has to do.
            m.ownWords ? { text: detail } : modelText(live, leftOut ? {} : failure),
          )
          this.forgetMissingConversation(id, detail)
          this.abandonRewind(live, detail, m.chatOver)
        }
        // The cost is cumulative per process (and carried over on resume): report the delta.
        const previous = this.store.getLastCost(id)
        const total = m.totalCostUsd
        this.store.setLastCost(id, total)
        const details = mergeDetails(live.held, {
          // The text of a failed answer, also of one that was stopped while it failed, can be the provider's own refusal.
          result: m.ok && status !== 'error' ? m.text : null,
          numTurns: m.numTurns,
          durationMs: m.durationMs,
          costUsd: total >= previous ? total - previous : total,
          usage: m.usage,
        })
        void this.refreshMcpStatus(live)
        // The main reply ended, background work did not: the turn stays open until the agent is done, background
        // subagents and its answers to them included. Until then the chat is busy, as it is to everything else.
        if (status === 'success' && this.stillWorking(live)) {
          live.held = details
          live.heldAnswering = false
          if (!live.subagents.replyDone && live.subagents.backgroundRunning() > 0) {
            live.subagents.replyDone = true
            this.publishSubagents(live)
          }
          this.checkHeld(live)
          return
        }
        this.finishTurn(live, status, details)
        // The next message starts a new process, which reads the login that is there then.
        if (loginRefused) this.closeLive(id)
        return
      }
    }
  }

  /**
   * A scheduled run in a chat whose conversation is Claude's, on an install whose new work runs on Codex or Gemini, and
   * Claude's sign-in is refused: nobody is there to sign in, so one plain line in place of the card.
   */
  private claudeChatUnattended(sessionId: string): void {
    this.login?.refused()
    this.log(`session ${sessionId}: scheduled run not done: the chat runs on Claude, and the Claude login is refused`)
    this.store.append(sessionId, 'error', { code: NOTICE, message: claudeChatMessage(this.newChatRuntime()) })
  }

  /** The runtime a chat with no conversation starts on: the one chosen for it, else the one set for new work, once it is started (createLive). */
  private newChatRuntime(provider: Session['provider'] = null): Runtime {
    const fresh = { sdkSessionId: null, provider }
    return this.runtimeFor(fresh)
  }

  /**
   * The runtime the chat's next turn runs on (docs/internals/agent-api.md › GET /sessions/:id): its process's while one runs, else
   * its conversation's, else that of new chats.
   */
  runtimeOf(session: Session): Runtime {
    const live = this.live.get(session.id)
    if (live) return live.runtime ?? 'claude'
    return this.runtimeFor(session)
  }

  private runtimeFor(session: Pick<Session, 'sdkSessionId' | 'provider'>): Runtime {
    if (this.onCodex(session)) return 'codex'
    if (this.onOpenRouter(session)) return 'openrouter'
    return this.onGemini(session) ? 'gemini' : 'claude'
  }

  /** What runs this chat, for a short call about it (its title). Refused while its runtime does not run: no other one takes its words. */
  hostsOf(session: Session): { codex: CodexServer | null; gemini: GeminiHost | null } {
    const runtime = this.runtimeOf(session)
    const codex = runtime === 'codex' || runtime === 'openrouter' ? (this[runtime]?.server ?? null) : null
    const gemini = runtime === 'gemini' ? this.gemini : null
    if (runtime !== 'claude' && !codex && !gemini) throw new HttpError(503, 'busy', `${providerName(runtime)} does not run now.`)
    return { codex, gemini }
  }

  /** The error the chat shows as a "Log in to Claude" card, with what the card needs to name the step. */
  private loginNeeded(sessionId: string): void {
    this.login?.refused()
    this.store.append(sessionId, 'error', {
      code: LOGIN_NEEDED,
      message: LOGIN_NEEDED_MESSAGE,
      ...(this.login ? { login: this.login.report() } : {}),
    })
  }

  /**
   * After a successful result: whether the turn waits on more work. It does while background subagents run. A turn
   * that had background subagents also waits until a CLI that reports its state says idle, which it does after its
   * last result, its answers to those subagents included (the SDK ends a run on the same rule): a subagent that ended
   * while the reply streamed is answered after that result. Other turns end at their result, as before.
   */
  private stillWorking(live: Live): boolean {
    if (live.subagents.backgroundRunning() > 0) return true
    if (live.cliState === null || live.cliState === 'idle') return false
    return live.held !== null || live.subagents.hadBackground()
  }

  private publishSubagents(live: Live): void {
    this.store.append(live.sessionId, 'session.subagents', live.subagents.snapshot())
  }

  /**
   * The quiet limit of a held turn runs only while nothing is expected: no background subagent runs and the main thread
   * has not started another answer since the last result.
   */
  private checkHeld(live: Live): void {
    if (!live.held || !live.turnActive) return
    if (live.subagents.backgroundRunning() > 0 || live.heldAnswering) {
      if (live.heldTimer) clearTimeout(live.heldTimer)
      live.heldTimer = null
    } else if (!live.heldTimer) this.armHeld(live)
  }

  private armHeld(live: Live): void {
    if (live.heldTimer) clearTimeout(live.heldTimer)
    live.heldTimer = setTimeout(() => {
      live.heldTimer = null
      if (!live.held || !live.turnActive || live.closed) return
      // A question or plan card open in the turn waits on staff, not on the CLI.
      if (this.registry.openCount(live.sessionId) > 0) return this.armHeld(live)
      if (live.subagents.backgroundRunning() > 0 || live.heldAnswering) return
      this.log(`session ${live.sessionId}: the agent stayed quiet after its last result, ending the held turn`)
      this.finishTurn(live, live.interrupted ? 'interrupted' : 'success')
    }, HELD_QUIET_MS)
    live.heldTimer.unref()
  }

  /** A server that reported `pending` at init connects on first use, and one can lose its sign-in mid-session. */
  private async refreshMcpStatus(live: Live): Promise<void> {
    const servers = await live.proc.mcpServerStatus().catch(() => null)
    if (!servers || live.closed) return
    const mcpServers = mcpSummary(servers)
    const serialized = JSON.stringify(mcpServers)
    if (serialized === live.mcpStatus) return
    live.mcpStatus = serialized
    this.store.append(live.sessionId, 'session.mcp', { mcpServers })
  }

  private syncMode(sessionId: string, sdkMode: string): void {
    const mode = toMode(sdkMode)
    if (this.store.getSession(sessionId)?.permissionMode === mode) return
    this.store.updateSession(sessionId, { permissionMode: mode })
    this.store.append(sessionId, 'mode.changed', { permissionMode: mode })
  }

  private emitTurnCompleted(
    sessionId: string,
    status: 'success' | 'error' | 'interrupted',
    durationMs: number,
    details?: {
      result: string | null
      numTurns: number
      durationMs: number
      costUsd: number
      usage: { inputTokens: number; outputTokens: number }
    },
  ): void {
    this.store.append(sessionId, 'turn.completed', {
      status,
      ...(details ?? { result: null, numTurns: 0, durationMs, costUsd: 0, usage: { inputTokens: 0, outputTokens: 0 } }),
    })
  }

  private finishTurn(
    live: Live,
    status: 'success' | 'error' | 'interrupted',
    details?: Parameters<SessionManager['emitTurnCompleted']>[3],
    nextStatus: SessionStatus = 'idle',
  ): void {
    if (!live.turnActive) return
    // A held turn that ends any other way (Stop, the process ending, a close) still reports what it cost.
    if (live.held) details = { ...(details ?? live.held), durationMs: Date.now() - live.turnStartedAt }
    live.turnActive = false
    live.interrupted = false
    if (live.interruptTimer) clearTimeout(live.interruptTimer)
    live.interruptTimer = null
    if (live.heldTimer) clearTimeout(live.heldTimer)
    live.heldTimer = null
    live.held = null
    this.registry.cancelAll(live.sessionId, 'closed')
    this.emitTurnCompleted(live.sessionId, status, Date.now() - live.turnStartedAt, details)
    this.setStatus(live.sessionId, nextStatus)
    live.idleSince = Date.now()
    this.publishStaged(live)
    if (live.outdated) this.destroyLive(live)
    if (!live.closed) {
      live.idleTimer = setTimeout(() => {
        this.log(`session ${live.sessionId}: idle, closing CLI`)
        this.closeLive(live.sessionId)
      }, this.cfg.sessionIdleMs)
      live.idleTimer.unref()
    }
    // A finished turn makes this process evictable, which may unblock a queued one.
    this.drainQueue()
  }

  /** An `error` line of the chat in plain words, with an error id. What happened goes to the log with the same id. */
  private report(sessionId: string, where: string, error: unknown, { text, logged, ...problem }: TurnError): void {
    const { text: message } = reportError({
      where: `session ${sessionId}: ${where}`,
      error: logged ?? error,
      text,
      log: this.log,
      mask: maskForLog,
    })
    this.store.append(sessionId, 'error', { code: 'internal', message, ...(problem.kind === 'other' ? {} : problem) })
  }

  /**
   * The organization refused a field that Claude Code adds by itself, before any answer: the same message goes once more, to a new process
   * that leaves the field out. The person sees one turn, and so does the model: the new process goes on from before the message.
   */
  private sendOnceMore(live: Live): boolean {
    const message = live.unanswered
    if (!message) return false
    this.beforeLastMessage(live.sessionId)
    const session = this.store.getSession(live.sessionId)
    if (!session) return false
    this.destroyLive(live)
    try {
      const next = this.createLive(session)
      next.onceMore = true
      this.beginTurn(next, message)
      next.turnStartedAt = live.turnStartedAt
    } catch (err) {
      this.report(live.sessionId, 'the agent process did not start again', err, { text: AGENT_NOT_STARTED })
      this.finishTurn(live, 'error')
    }
    return true
  }

  /** Takes the conversation back to before the chat's last message, as `rewind` does. Where that is not known, it stays, and has the message twice. */
  private beforeLastMessage(sessionId: string): void {
    const last = this.store.lastMessage(sessionId)
    // A summary since has the message in it.
    if (!last?.anchor || last.seq <= this.store.getCompactedSeq(sessionId)) return
    // With no conversation, the chat would start on its chosen provider, or on that of new chats.
    if (!last.anchor.sdkSessionId && this.newChatRuntime(this.store.getSession(sessionId)?.provider) !== 'claude') return
    this.store.updateSession(sessionId, { sdkSessionId: last.anchor.sdkSessionId })
    this.store.setResumeAt(sessionId, last.anchor.uuid)
    this.store.setChainPoint(sessionId, last.anchor)
  }

  /** What the chat keeps of a step that failed: the raw text can hold paths, addresses or a server's whole answer. The agent has it. */
  private failedStep(live: Live, { toolUseId, content }: { toolUseId: string; content: string }): string {
    if (live.interrupted) return 'Stopped.'
    if ([...(live.declined ?? [])].some((refused) => refused === toolUseId || content.includes(refused))) return 'Not allowed.'
    return reportError({
      where: `session ${live.sessionId}: a step failed`,
      error: errorForLog(content, 300, maskForLog),
      text: STEP_FAILED,
      log: this.log,
    }).text
  }

  /** `error` null: the process just ended. With no `text`, the kind of the error picks it. */
  private failTurn(live: Live, where: string, error: unknown, text?: string): void {
    this.registry.cancelAll(live.sessionId, 'closed')
    const failure = { type: live.modelError, text: error instanceof Error ? error.message : null }
    if (!text && !live.interrupted) live.keyCall?.failed(failure)
    this.report(live.sessionId, where, error ?? where, text ? { text } : modelText(live, failure))
    this.finishTurn(live, 'error')
    this.closeLive(live.sessionId)
  }

  /**
   * The Zernio key changed: each chat goes on with its whole conversation in a new process, at its next message. With a
   * runtime (a new Codex sign-in), only the chats of that runtime.
   */
  renewProcesses(runtime?: Live['runtime']): void {
    for (const live of [...this.live.values()]) {
      if (runtime && live.runtime !== runtime) continue
      if (live.turnActive) live.outdated = true
      else this.destroyLive(live)
    }
    this.drainQueue()
  }

  private destroyLive(live: Live): void {
    if (this.live.get(live.sessionId) === live) this.live.delete(live.sessionId)
    live.closed = true
    if (live.idleTimer) clearTimeout(live.idleTimer)
    if (live.interruptTimer) clearTimeout(live.interruptTimer)
    if (live.heldTimer) clearTimeout(live.heldTimer)
    this.registry.cancelAll(live.sessionId, 'closed')
    try {
      live.proc.close()
    } catch (err) {
      this.log(`session ${live.sessionId}: close failed: ${(err as Error).message}`)
    }
    live.releaseMcp?.()
  }

  private closeLive(sessionId: string): void {
    const live = this.live.get(sessionId)
    if (!live) return
    this.destroyLive(live)
    this.drainQueue()
  }

  // ---- staged learnings (knowledge files Madison edited in the conversation's worktree; see staging.ts)

  /** After a turn: tell the chat what the conversation has staged. */
  private publishStaged(live: Live): void {
    if (live.cwd === this.cfg.agentCwd) return
    void this.showStaged(live.sessionId)
  }

  private async showStaged(sessionId: string): Promise<void> {
    try {
      const set = await this.workspaces.stagedSet(sessionId)
      if (this.store.getSession(sessionId)) this.store.append(sessionId, 'session.staged', set)
    } catch (err) {
      this.log(`session ${sessionId}: could not read staged files: ${(err as Error).message}`)
    }
  }

  /**
   * A staff decision on the staged files: approve commits them as Madison and pushes to main, reject
   * discards them. Refused while a turn is running, so a half-written edit is never committed, and when the change
   * would put too much in every chat (the files stay staged, and the chat's list does not change). An approve names the set
   * that the person saw (`seen`): when the files are not those any more, nothing is committed and the chat gets the new list.
   */
  async decideStaged(sessionId: string, decision: 'approve' | 'reject', userEmail: string | null, seen?: string): Promise<void> {
    const live = this.live.get(sessionId)
    if (live?.turnActive) throw conflict('Madison is still answering. Decide when the answer has ended.')
    if (decision === 'approve') {
      if (seen === undefined) throw conflict(OTHER_VERSION)
      const { refused, changed, ...result } = await this.workspaces.approve(sessionId, { userEmail, seen })
      if (changed) await this.showStaged(sessionId)
      if (refused) throw conflict(refused)
      this.store.append(sessionId, 'session.committed', { ...result, approvedBy: userEmail })
    } else {
      const files = await this.workspaces.reject(sessionId)
      this.store.append(sessionId, 'session.discarded', { files, discardedBy: userEmail })
    }
  }

  private setStatus(sessionId: string, status: SessionStatus): void {
    const session = this.store.getSession(sessionId)
    if (!session || session.status === status) return
    this.store.updateSession(sessionId, { status })
    this.store.append(sessionId, 'session.status', { status })
  }

  // ---- requests (questions, permission prompts, plan approval)
  // In bypassPermissions only AskUserQuestion, and a PreToolUse hook's `ask` (Madison's routine and alert writes,
  // agentWriteHooks, and Zernio writes outside ads, ZERNIO_HOOK), reach canUseTool; plan mode still asks for ExitPlanMode.

  private async canUseTool(
    sessionId: string,
    toolName: string,
    input: Record<string, unknown>,
    toolUseId: string,
    signal: AbortSignal,
  ): Promise<PermissionResult> {
    if (isClaudeAiTool(toolName)) {
      return { behavior: 'deny', message: 'claude.ai connector tools are disabled in this service.' }
    }
    const live = this.live.get(sessionId)
    if (!live || !live.turnActive || live.interrupted) {
      return { behavior: 'deny', message: 'No active turn.', interrupt: true }
    }
    if (isUnattendedTurn(this.store, sessionId)) {
      this.log(`session ${sessionId}: ${toolName} refused in a scheduled run: nobody answers a card there`)
      live.declined?.add(toolUseId)
      return { behavior: 'deny', message: toolName === 'AskUserQuestion' ? NOBODY_ANSWERS : NOBODY_ALLOWS }
    }
    const requestId = randomBytes(12).toString('hex')
    // The server that the card is for: a person can remove it and add another one of the same name while the card waits.
    const at = this.cfg.customMcp?.serverOf(toolName)
    const request: AgentRequest =
      toolName === 'AskUserQuestion'
        ? { requestId, kind: 'question', toolUseId, questions: toQuestions(input) }
        : toolName === 'ExitPlanMode'
          ? { requestId, kind: 'plan', toolUseId, plan: typeof input.plan === 'string' ? input.plan : '' }
          : { requestId, kind: 'permission', toolUseId, toolName, input }

    this.store.insertRequest(sessionId, request)
    this.openCard(sessionId, request)
    this.setStatus(sessionId, 'waiting')

    const resolution = await this.registry.open(sessionId, requestId, signal)
    if (resolution.type === 'cancelled') {
      if (this.goesOnUnanswered(sessionId, resolution.reason)) {
        live.declined?.add(toolUseId)
        return { behavior: 'deny', message: NOBODY_ANSWERED }
      }
      return { behavior: 'deny', message: 'The user interrupted before answering.', interrupt: true }
    }
    const reply = resolution.reply
    if (reply.kind === 'question') {
      return { behavior: 'allow', updatedInput: { ...storable(input), answers: reply.answers } }
    }
    if (reply.kind === 'permission') {
      // The MCP proxy runs a Zernio write outside ads only with this approval.
      if (reply.decision === 'allow') this.cfg.mcpProxy?.approve(sessionId, toolName, input, at)
      else live.declined?.add(toolUseId)
      return reply.decision === 'allow'
        ? { behavior: 'allow', updatedInput: input }
        : { behavior: 'deny', message: reply.message?.trim() || 'The user denied this action.' }
    }
    if (reply.decision === 'approve') {
      return {
        behavior: 'allow',
        updatedInput: input,
        updatedPermissions: [{ type: 'setMode', mode: this.cfg.workMode, destination: 'session' }],
      }
    }
    live.declined?.add(toolUseId)
    return {
      behavior: 'deny',
      message: reply.feedback?.trim()
        ? `The user rejected the plan with this feedback: ${reply.feedback.trim()}`
        : 'The user rejected the plan. Stay in plan mode and revise it.',
    }
  }

  /**
   * Codex's request_user_input: the same question card as AskUserQuestion. The answers go back by question id, or null
   * when there is no turn, or the person interrupted. In a scheduled run each answer says that nobody watches.
   */
  private async askCodexQuestions(
    sessionId: string,
    questions: CodexQuestion[],
    signal: AbortSignal,
  ): Promise<Record<string, string[]> | null> {
    const live = this.live.get(sessionId)
    if (!live || !live.turnActive || live.interrupted) return null
    if (isUnattendedTurn(this.store, sessionId)) {
      this.log(`session ${sessionId}: a question refused in a scheduled run: nobody answers a card there`)
      return Object.fromEntries(questions.map((q) => [q.id, [NOBODY_ANSWERS]]))
    }
    const requestId = randomBytes(12).toString('hex')
    const request: AgentRequest = {
      requestId,
      kind: 'question',
      toolUseId: requestId,
      questions: storable(questions.map((q) => ({ question: q.question, header: q.header, multiSelect: false, options: q.options }))),
    }
    this.store.insertRequest(sessionId, request)
    this.store.append(sessionId, 'request.opened', request)
    this.setStatus(sessionId, 'waiting')
    const resolution = await this.registry.open(sessionId, requestId, signal)
    if (resolution.type === 'cancelled')
      return this.goesOnUnanswered(sessionId, resolution.reason)
        ? Object.fromEntries(questions.map((q) => [q.id, [NOBODY_ANSWERED]]))
        : null
    if (resolution.reply.kind !== 'question') return null
    const answers = resolution.reply.answers
    const out: Record<string, string[]> = {}
    for (const q of questions) {
      const answer = answers[storable(q.question)]
      if (typeof answer === 'string' && answer) out[q.id] = [answer]
    }
    return out
  }

  /** Whether a card without an answer only ran out of time, so the turn goes on: nobody stopped it, and the agent did not. */
  private goesOnUnanswered(sessionId: string, reason: CancelReason): boolean {
    const live = this.live.get(sessionId)
    if (reason !== 'expired' || !live?.turnActive || live.interrupted) return false
    if (this.registry.openCount(sessionId) === 0) this.setStatus(sessionId, 'running')
    return true
  }

  /** Runs synchronously when a request settles, so request.resolved lands before whatever follows. */
  private onRequestSettled(sessionId: string, requestId: string, resolution: Resolution): void {
    const row = this.store.getRequest(sessionId, requestId)
    if (!row || !this.store.closeRequest(requestId)) return
    let payload: Record<string, unknown>
    let resolvedBy: string | null = null
    if (resolution.type === 'cancelled') {
      payload = { cancelled: true, reason: resolution.reason }
    } else {
      const { kind: _kind, userEmail, ...rest } = resolution.reply
      payload = rest
      resolvedBy = userEmail ?? null
    }
    this.store.append(sessionId, 'request.resolved', {
      requestId,
      kind: row.request.kind,
      resolution: payload,
      resolvedBy,
    })
    if (resolution.type !== 'reply') return
    if (resolution.reply.kind === 'plan' && resolution.reply.decision === 'approve') this.syncMode(sessionId, 'default')
    const live = this.live.get(sessionId)
    if (live?.turnActive && this.registry.openCount(sessionId) === 0) this.setStatus(sessionId, 'running')
  }

  /** Delivers a user's reply. Returns false when the request is no longer waiting. */
  reply(requestId: string, reply: RequestReply): boolean {
    return this.registry.reply(requestId, reply)
  }

  // ---- controls

  async setMode(sessionId: string, mode: PermissionMode): Promise<void> {
    const session = this.store.getSession(sessionId)
    if (!session) return
    if (mode === 'plan' && this.onCodex(session)) throw conflict('Plan mode is not available when Madison runs on Codex.')
    if (mode === 'plan' && this.onOpenRouter(session)) throw conflict('Plan mode is not available when Madison runs on OpenRouter.')
    if (mode === 'plan' && this.onGemini(session)) throw conflict('Plan mode is not available when Madison runs on Gemini.')
    const live = this.live.get(sessionId)
    if (live) await live.proc.setPermissionMode(this.cliMode(mode))
    this.syncMode(sessionId, mode)
  }

  /**
   * The provider and the model of this chat from its next message on; `model` null is the provider's own. An answer that runs now, and the
   * background work of the last one, end on the model that they have. A chat with a conversation keeps its provider: its history goes to
   * no other company.
   */
  setModel(session: Session, provider: Runtime, model: string | null): void {
    const live = this.live.get(session.id)
    const now = this.runtimeOf(session)
    const started = live !== undefined || session.sdkSessionId !== null || session.status !== 'idle'
    if (started && now !== provider)
      throw conflict(`This chat runs on ${providerName(now)}. Start a new chat to use ${providerName(provider)}.`)
    if (session.provider === provider && session.model === model) return
    this.store.updateSession(session.id, { provider, model })
    this.store.append(session.id, 'model.changed', { provider, model })
    if (live) live.outdated = true
  }

  /**
   * The API's 'default' mode runs as the configured work mode (bypassPermissions by default): tools
   * run without approval cards, deny rules still apply, and AskUserQuestion still reaches the chat.
   */
  private cliMode(mode: PermissionMode): 'plan' | Config['workMode'] {
    return mode === 'plan' ? 'plan' : this.cfg.workMode
  }

  async interrupt(sessionId: string): Promise<void> {
    const queued = this.queue.findIndex((e) => e.sessionId === sessionId)
    if (queued >= 0) {
      this.queue.splice(queued, 1)
      this.emitTurnCompleted(sessionId, 'interrupted', 0)
      this.setStatus(sessionId, 'idle')
      return
    }
    const live = this.live.get(sessionId)
    if (!live || !live.turnActive) return
    live.interrupted = true
    this.cfg.mcpProxy?.dropApprovals(sessionId)
    this.registry.cancelAll(sessionId, 'interrupted')
    // If the CLI never reports the interrupted turn, close it out ourselves. A second Stop has no timer of its own: it would end the next turn.
    if (!live.interruptTimer) {
      live.interruptTimer = setTimeout(() => {
        if (!live.turnActive) return
        this.log(`session ${sessionId}: no result after interrupt, closing CLI`)
        this.finishTurn(live, 'interrupted')
        this.closeLive(sessionId)
      }, INTERRUPT_GRACE_MS)
      live.interruptTimer.unref()
    }
    try {
      await live.proc.interrupt()
    } catch (err) {
      this.log(`session ${sessionId}: interrupt failed: ${(err as Error).message}`)
    }
  }

  /**
   * POST /sessions/:id/rewind: the chat goes back to just before one of its user messages. The next process resumes
   * the Claude conversation only up to the entry that message continued from, as a fork, and the log records the cut:
   * the message and everything after it no longer count. Only an idle chat can rewind.
   */
  rewind(sessionId: string, messageId: string): PersistedEvent {
    const session = this.store.getSession(sessionId)
    if (!session) throw notFound('session not found')
    if (session.status === 'closed') throw conflict(CHAT_CLOSED)
    if (session.status !== 'idle' || this.live.get(sessionId)?.turnActive)
      throw conflict('Madison is still answering; edit the message once the answer has ended')
    const message = this.store.getMessage(sessionId, messageId)
    if (!message || this.store.wasRemoved(sessionId, message.seq)) throw notFound('message not found')
    if (!message.anchor) {
      throw conflict(
        'Madison cannot go back to this message: it has no record of where the conversation stood before it. The message is from before messages could be edited, or the answer before it stopped before Madison wrote anything. Edit a later message, or start a new chat.',
      )
    }
    // Going back to the start needs no entry from the old conversation; any other point must come after the last summary.
    const fresh = message.anchor.sdkSessionId === null && message.anchor.uuid === null
    // A Gemini session cannot be resumed up to an earlier message: only the start of the chat.
    if (!fresh && isGeminiConversation(message.anchor.sdkSessionId))
      throw conflict('With Gemini, Madison can go back only to the first message of a chat. Start a new chat, or edit the first message.')
    if (!fresh && message.seq <= this.store.getCompactedSeq(sessionId)) {
      throw conflict(
        'Madison summarised the conversation after this message to make room, so it cannot go back to it. Edit a later message, or start a new chat.',
      )
    }
    // The live process holds the whole conversation; the next one starts at the cut.
    this.closeLive(sessionId)
    this.store.keepRewindUndo(sessionId)
    this.store.updateSession(sessionId, { sdkSessionId: message.anchor.sdkSessionId })
    this.store.setResumeAt(sessionId, message.anchor.uuid)
    this.store.setChainPoint(sessionId, message.anchor)
    return this.store.append(sessionId, 'session.rewound', { messageId, seq: message.seq })
  }

  /**
   * DELETE /sessions/:id: stop everything and mark the session closed. The chat is deleted but can still be restored, so
   * the log and the worktree with its staged edits stay until the purge.
   */
  closeSession(sessionId: string): void {
    const queued = this.queue.findIndex((e) => e.sessionId === sessionId)
    if (queued >= 0) {
      this.queue.splice(queued, 1)
      this.emitTurnCompleted(sessionId, 'interrupted', 0)
    }
    const live = this.live.get(sessionId)
    if (live) {
      live.interrupted = true
      this.registry.cancelAll(sessionId, 'closed')
      this.finishTurn(live, 'interrupted', undefined, 'closed')
      this.closeLive(sessionId)
    }
    this.setStatus(sessionId, 'closed')
  }

  /** POST /sessions/:id/reopen: a deleted chat is restored. It is idle again, with its log and staged edits as they were. */
  reopenSession(sessionId: string): void {
    const session = this.store.getSession(sessionId)
    if (!session) throw notFound('session not found')
    if (this.purging.has(sessionId)) throw conflict('the conversation is being deleted for good')
    if (session.status !== 'closed') return
    this.setStatus(sessionId, 'idle')
    this.log(`session ${sessionId}: restored`)
  }

  /**
   * DELETE /sessions/:id?purge=true, and the daily purge: the session, its log, its worktree and the files of its conversations go for good.
   * `ifClosed` (every purge of the web app but one of a long-expired chat, and the daily purge here) refuses a session that is not closed, as one just restored is. While a purge runs, a
   * restore of the same session is refused.
   */
  async purgeSession(sessionId: string, { ifClosed = false }: { ifClosed?: boolean } = {}): Promise<void> {
    const session = this.store.getSession(sessionId)
    if (!session) throw notFound('session not found')
    if (ifClosed && session.status !== 'closed')
      throw conflict('This conversation is open again. If it is still in Deleted, restore it, then delete it again.')
    // A second call waits for the purge already running, so it answers only once the session is gone (or failed).
    const running = this.purging.get(sessionId)
    if (running) return running
    const purge = (async () => {
      this.closeSession(sessionId)
      // All files before the rows, which have the ids of the conversations: a delete that stops half way is found again and done again.
      const removed = new Set<string>()
      const removeConversations = async () => {
        const left = () => this.store.conversationsOf(sessionId).filter((id) => !removed.has(id))
        for (let ids = left(); ids.length > 0; ids = left()) {
          try {
            await this.removeFiles(sessionId, ids)
            for (const id of ids) removed.add(id)
          } catch (err) {
            // Codex keeps a thread while a fork needs it, and that fork can have come only now: again, with it.
            if (left().every((id) => ids.includes(id))) throw err
          }
        }
      }
      await removeConversations()
      await this.workspaces.purge(sessionId)
      // A conversation that was still starting can have come meanwhile. From here to the rows, nothing waits.
      await removeConversations()
      this.images?.removeSession(sessionId)
      this.store.deleteSession(sessionId)
      this.cfg.customMcp?.chatDeleted(sessionId)
      this.log(`session ${sessionId}: purged`)
    })()
    this.purging.set(sessionId, purge)
    try {
      await purge
    } finally {
      this.purging.delete(sessionId)
    }
  }

  private removeFiles(sessionId: string, conversations: readonly string[]): Promise<void> {
    return removeChatFiles(conversations, {
      dataDir: this.cfg.dataDir,
      codex: this.codex?.server ?? null,
      openrouter: this.openrouter?.server ?? null,
      gemini: this.gemini,
      log: (msg) => this.log(`session ${sessionId}: ${msg}`),
    })
  }

  /** A runtime made a conversation for the chat. When the chat was deleted for good meanwhile, its files go now (a failure is logged). */
  private keepConversation(sessionId: string, conversation: string, openRouterHost: string | null = null): void {
    if (!this.store.addConversation(sessionId, conversation, openRouterHost))
      void this.removeFiles(sessionId, [conversation]).catch(() => {})
  }

  /**
   * Purges the chats deleted more than `PURGE_AFTER_DAYS` ago. Runs at startup and once a day; a second run finds
   * nothing more to do. One that fails is logged and tried again on the next run.
   */
  async purgeExpired(now = new Date()): Promise<number> {
    const before = new Date(now.getTime() - PURGE_AFTER_DAYS * DAY_MS).toISOString()
    let purged = 0
    for (const session of this.store.listClosedBefore(before)) {
      try {
        await this.purgeSession(session.id, { ifClosed: true })
        purged += 1
      } catch (err) {
        this.log(`session ${session.id}: purge failed: ${(err as Error).message}`)
      }
    }
    if (purged > 0) this.log(`purge: ${purged} deleted chat${purged === 1 ? '' : 's'} older than ${PURGE_AFTER_DAYS} days removed`)
    return purged
  }

  /**
   * A minute after startup (once the service takes requests, since the apps call back), then daily: the purge above,
   * then `thenApps`, which asks the apps to purge their copy of the chats deleted more than 30 days ago.
   */
  startPurge(thenApps: () => Promise<void> = async () => {}): void {
    const run = async () => {
      await this.purgeExpired().catch((err) => this.log(`purge failed: ${(err as Error).message}`))
      await thenApps().catch((err) => this.log(`purge: apps failed: ${(err as Error).message}`))
    }
    const first = setTimeout(() => void run(), PURGE_FIRST_RUN_MS)
    first.unref()
    this.purgeTimer = setInterval(() => void run(), DAY_MS)
    this.purgeTimer.unref()
  }

  shutdown(): void {
    if (this.purgeTimer) clearInterval(this.purgeTimer)
    if (this.roomTimer) clearTimeout(this.roomTimer)
    for (const live of [...this.live.values()]) this.destroyLive(live)
    this.queue.length = 0
  }
}
