import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type AgentUser, readAgentUser } from './agent-user.ts'
import { codeRepoName } from './codebase.ts'
import type { ZernioApiVersion } from './ad-changes.ts'
import { type LoadedMcpServers, loadMcpServers } from './mcp.ts'
import { McpProxy } from './mcp-proxy.ts'
import { type Overlay, readOverlay } from './overlay.ts'
import { dataFolder } from './shell-folders.ts'

export type CallbackTarget = { baseUrl: string; token: string | null }

/** Madison's web app, when `MADISON_APP_CALLBACK_URL` is set: the chats created there send their events there. */
function readCallbackApps(): Record<string, CallbackTarget> {
  const baseUrl = (process.env.MADISON_APP_CALLBACK_URL ?? '').replace(/\/+$/, '')
  const token = process.env.MADISON_APP_CALLBACK_TOKEN || ''
  // Both or nothing: without its token every callback would get a 401, and the app would accept work it cannot report.
  return baseUrl && token ? { madison: { baseUrl, token } } : {}
}

export type DefaultCallback = { callbackUrl: string | null; callbackToken: string | null; defaultCallbackApp: string | null }

/**
 * The default app: what a session or job that names no app writes back to, and where the job prompts' reads go.
 * `DEFAULT_CALLBACK_APP` names one of `callbackApps` (since ZERNIO-4127, `madison`:
 * Madison's web app, with its own URL and token), so the default moves without copying a token. Unset, it is
 * `APP_CALLBACK_URL` with `MADISON_AGENT_CALLBACK_TOKEN`, as before. Set to an app that is not configured, it throws:
 * the service does not start, so a wrong setting shows at once instead of sending the work back to Zernio.
 */
export function readDefaultCallback(env: NodeJS.ProcessEnv, apps: Record<string, CallbackTarget>): DefaultCallback {
  const name = (env.DEFAULT_CALLBACK_APP ?? '').trim()
  if (name) {
    if (!Object.hasOwn(apps, name))
      throw new Error(
        `DEFAULT_CALLBACK_APP is ${name}, which is not a configured callback app (set its URL and token, or remove the setting)`,
      )
    const app = apps[name]!
    return { callbackUrl: app.baseUrl, callbackToken: app.token, defaultCallbackApp: name }
  }
  return {
    callbackUrl: (env.APP_CALLBACK_URL ?? '').replace(/\/+$/, '') || null,
    callbackToken: env.MADISON_AGENT_CALLBACK_TOKEN || null,
    defaultCallbackApp: null,
  }
}

/** The app a session, job or import names, or the default app for none; null when that app is not configured. */
export function callbackTargetOf(
  cfg: Pick<Config, 'callbackUrl' | 'callbackToken' | 'callbackApps'>,
  app: string | null,
): CallbackTarget | null {
  if (app === null) return cfg.callbackUrl ? { baseUrl: cfg.callbackUrl, token: cfg.callbackToken } : null
  return Object.hasOwn(cfg.callbackApps ?? {}, app) ? cfg.callbackApps[app]! : null
}

export type Config = {
  port: number
  /** The address the service listens on (`MADISON_AGENT_HOST`): 127.0.0.1, or 0.0.0.0 in a container. */
  host: string
  token: string
  callbackUrl: string | null
  callbackToken: string | null
  /** The callback app whose URL and token `callbackUrl` and `callbackToken` hold (`DEFAULT_CALLBACK_APP`), or null for APP_CALLBACK_URL. */
  defaultCallbackApp: string | null
  /**
   * Other apps the agent can write back to, by the name `POST /sessions` and `POST /jobs` give in `app`: a session's events, a job's
   * input and result. Without `app`, `callbackUrl`, as before. The job prompts' other reads keep `callbackUrl`.
   */
  callbackApps: Record<string, CallbackTarget>
  maxLiveSessions: number
  sessionIdleMs: number
  /** Where the CLI runs outside a chat's own folder, and what the menus read: the checkout, or the overlay's merged folder. */
  agentCwd: string
  /** `defaults/` with the company folder on top (overlay.ts); null: no company folder and no defaults, the checkout as before. */
  overlay?: Overlay | null
  claudeExecutable: string
  /** The Linux user the claude CLI runs as (`AGENT_USER`, agent-user.ts); null: the service's own user, as before. */
  agentUser: AgentUser | null
  dataDir: string
  /** Where each conversation's git worktree lives. Must stay outside the paths the agent is denied to read. */
  worktreesDir: string
  /** Git URL of the product's code repository, mirrored for Madison to read; empty turns the mirror off. */
  codeRepoUrl: string
  /** Where that read-only mirror lives. Must stay outside the paths the agent is denied to read. */
  codeRepoDir: string
  defaultModel: string | null
  jobModel: string | null
  /** The small model that writes chat titles (`POST /titles`). */
  titleModel: string
  jobTimeoutMs: number
  /** CLI mode for the chat's 'default' (not plan) mode: bypassPermissions unless BYPASS_PERMISSIONS=false. */
  workMode: 'default' | 'bypassPermissions'
  /** MADISON_SHELL_IN_ROUTINES=true: a scheduled run, which nobody watches, has Claude Code's shell too. Off by default. */
  shellInRoutines: boolean
  mcp: LoadedMcpServers
  /** AGENT_MCP_PROXY=on: the CLI reaches the HTTP MCP servers through the service, never with their tokens (mcp-proxy.ts). */
  mcpProxy?: McpProxy | null
  /** The Zernio key the service uses to list staged ad changes and apply a staff decision; the agent never sees it. */
  zernioApiKey: string | null
  /** The API that holds the changes Madison stages: the version of her Zernio MCP server, so `MCP_ZERNIO_URL` moves both. */
  zernioApi: ZernioApiVersion
}

const here = dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = resolve(here, '..', '..', '..')

const DEFAULT_ENV_FILE = join(homedir(), '.config', 'madison-agentd', 'env')

/** Loads the env file (if present) without overriding variables that are already set. */
export const envFilePath = (): string => process.env.MADISON_AGENTD_ENV_FILE ?? DEFAULT_ENV_FILE

export function loadEnvFile(path = envFilePath()): void {
  if (existsSync(path)) process.loadEnvFile(path)
}

/** AGENT_MCP_PROXY: `on` turns the MCP auth proxy on; unset or `off` keeps the servers in the CLI's config as before. */
export function readMcpProxy(
  mcp: LoadedMcpServers,
  port: number,
  agentUser: AgentUser | null,
  env: NodeJS.ProcessEnv = process.env,
): McpProxy | null {
  const raw = (env.AGENT_MCP_PROXY ?? '').trim()
  if (raw === '' || raw === 'off') return null
  if (raw !== 'on') throw new Error(`AGENT_MCP_PROXY must be on or off, not ${JSON.stringify(raw)}`)
  // The proxy keeps the tokens in the service, and only a separate user keeps the agent's shell out of the service.
  if (!agentUser) throw new Error('AGENT_MCP_PROXY=on needs AGENT_USER: the two protect the keys only together (docs/user/agent-user.md)')
  return new McpProxy(mcp.servers, `http://127.0.0.1:${port}`)
}

/**
 * MADISON_AGENT_HOST: unset, only this computer reaches the service. In a container, loopback is the container itself, so
 * there it is 0.0.0.0, and the container's network decides who reaches the port.
 */
export function readListenHost(env: NodeJS.ProcessEnv = process.env): string {
  const host = (env.MADISON_AGENT_HOST ?? '').trim() || '127.0.0.1'
  if (host !== '127.0.0.1' && host !== '0.0.0.0')
    throw new Error(`MADISON_AGENT_HOST must be 127.0.0.1 or 0.0.0.0, not ${JSON.stringify(host)}`)
  return host
}

function int(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer`)
  return n
}

/** v1 and v2 keep their staged changes apart: the Ads tab must read the list of the server that stages them. */
export function zernioApiOf({ servers }: LoadedMcpServers): ZernioApiVersion {
  const server = servers.zernio
  return server && 'url' in server && !new URL(server.url).pathname.startsWith('/v2/') ? 'v1' : 'v2'
}

/** The older name first: an install that has it keeps its key, also when it has a `ZERNIO_API_KEY` for another use. */
const ZERNIO_KEY_NAMES = ['MCP_ZERNIO_API_KEY', 'ZERNIO_API_KEY'] as const

/** The Zernio API key: `MCP_ZERNIO_API_KEY`, else `ZERNIO_API_KEY`. */
export const zernioKeyOf = (env: NodeJS.ProcessEnv): string | null => ZERNIO_KEY_NAMES.map((name) => env[name]).find(Boolean) ?? null

/**
 * What the log says at start about the key: the name of its variable, never the value. Null without a key. In Docker it is
 * always the older name: compose.yaml gives this service the `ZERNIO_API_KEY` of `.env` under that one.
 */
export function zernioKeyNote(env: NodeJS.ProcessEnv): string | null {
  const [used, other] = ZERNIO_KEY_NAMES.filter((name) => env[name])
  if (!used) return null
  if (other && env[other] !== env[used]) return `warning: ${used} and ${other} are both set and differ: the Zernio key is from ${used}`
  return `the Zernio key is from ${used}`
}

/** The environment for mcp-servers.json, which names the older variable of the Zernio key. */
export const mcpEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...env, MCP_ZERNIO_API_KEY: zernioKeyOf(env) ?? undefined })

/**
 * The mirror's folder: `madison-repos/<the repository's name, lower case>` in the home folder, `code` with no repository.
 * The mirror deletes its folder before a clone, so a name such as `..` that leaves `madison-repos` stops the start.
 */
export function defaultCodeRepoDir(url: string, home = homedir()): string {
  const name = url ? codeRepoName(url) : 'code'
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name))
    throw new Error(
      "The code repository has no usable name for its mirror folder (the last part of its URL's path): use a repository with a plain name, or set CODE_REPO_DIR",
    )
  return join(home, '.local', 'share', 'madison-repos', name.toLowerCase())
}

export function readConfig(): Config {
  const token = process.env.MADISON_AGENT_TOKEN ?? ''
  if (token.length < 24) throw new Error('MADISON_AGENT_TOKEN is missing or too short (need at least 24 chars)')
  const callbackApps = readCallbackApps()
  const defaultCallback = readDefaultCallback(process.env, callbackApps)
  const dataDir = dataFolder()
  const port = int('PORT', 8787)
  const zernioApiKey = zernioKeyOf(process.env)
  const mcp = loadMcpServers(undefined, mcpEnv(process.env))
  const agentUser = readAgentUser()
  const worktreesDir = resolve(process.env.WORKTREES_DIR || join(homedir(), '.local', 'share', 'madison-worktrees'))
  const codeRepoUrl = process.env.CODE_REPO_URL ?? ''
  const overlay = readOverlay(process.env, { codeDir: REPO_ROOT, worktreesDir })
  return {
    port,
    host: readListenHost(),
    token,
    callbackUrl: defaultCallback.callbackUrl,
    callbackToken: defaultCallback.callbackToken,
    defaultCallbackApp: defaultCallback.defaultCallbackApp,
    callbackApps,
    maxLiveSessions: Math.max(1, int('MAX_LIVE_SESSIONS', 3)),
    sessionIdleMs: int('SESSION_IDLE_MS', 600_000),
    agentCwd: overlay?.liveDir ?? resolve(process.env.AGENT_CWD || REPO_ROOT),
    overlay,
    claudeExecutable: process.env.CLAUDE_EXECUTABLE || join(homedir(), '.local', 'bin', 'claude'),
    agentUser,
    dataDir,
    worktreesDir,
    codeRepoUrl,
    codeRepoDir: resolve(process.env.CODE_REPO_DIR || defaultCodeRepoDir(codeRepoUrl)),
    defaultModel: process.env.DEFAULT_MODEL || null,
    jobModel: process.env.JOB_MODEL || process.env.DEFAULT_MODEL || null,
    titleModel: process.env.TITLE_MODEL || 'claude-haiku-5-5',
    jobTimeoutMs: int('JOB_TIMEOUT_MS', 600_000),
    workMode: process.env.BYPASS_PERMISSIONS === 'false' ? 'default' : 'bypassPermissions',
    shellInRoutines: process.env.MADISON_SHELL_IN_ROUTINES === 'true',
    mcp,
    mcpProxy: readMcpProxy(mcp, port, agentUser),
    zernioApiKey,
    zernioApi: zernioApiOf(mcp),
  }
}
