// The one check of the Claude login (docs/user/claude-login.md), shared by chats, jobs, `GET /health` and `POST /login/check`.
// Madison never offers a login and never reads, stores or logs a token: it reads what Claude Code says about its login.

import { query } from '@anthropic-ai/claude-agent-sdk'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { existsSync } from 'node:fs'
import { refusesOnlyContextManagement } from '@madison/errors'
import { agentStatusExec, claudeLogin, claudeVersion, type ClaudeLogin } from './agent-user.ts'
import { loginSource, withoutLogins } from './anthropic-key.ts'
import type { Config } from './config.ts'
import { childEnv } from './guard.ts'
import { featureStart, forgetRefusedFeature, noteRefusedFeature, resultError } from './refused-feature.ts'
import { smallTurnOptions } from './titles.ts'

export type LoginState = 'ok' | 'needed' | 'unknown'
/** What kind of credential Claude Code uses: its own login, a token or a key from a setting, a cloud provider's, or another one (`apiKeyHelper`). */
export type LoginKind = 'login' | 'token' | 'api_key' | 'cloud' | 'other'

/** What the web app learns of the login: enough to name the next step. Never a value, a path or where Madison runs. */
export type LoginReport = {
  state: LoginState
  setup: 'computer' | 'docker'
  kind: LoginKind | null
  /** The name of the setting that holds the credential, when it is one. */
  setting: 'ANTHROPIC_API_KEY' | 'CLAUDE_CODE_OAUTH_TOKEN' | null
  /** The subscription, only when Claude Code names one. */
  plan?: string
  /**
   * Where the login comes from, never its value: `settings` (this service's own environment, `.env`, which always wins), `app`
   * (the Anthropic API key typed in the web app), or null.
   */
  loginSource: 'settings' | 'app' | null
  /** With `ok`: Claude answered with this login. False when only `auth status` says so, as after a start: it says that of a refused one too. */
  proven: boolean
}

/**
 * The errors of an assistant message that a new login or credential fixes. The CLI gives `authentication_failed` for no
 * login, an expired one, a wrong token and a wrong API key alike; only its text differs.
 */
const LOGIN_ERRORS: ReadonlySet<string> = new Set(['authentication_failed', 'oauth_org_not_allowed', 'cloud_credential_error'])
/** Errors that Anthropic gives only to a login it accepted. */
const ACCEPTED_ERRORS: ReadonlySet<string> = new Set(['rate_limit', 'overloaded', 'billing_error', 'model_not_found', 'max_output_tokens'])

export const isLoginError = (error: unknown): boolean => typeof error === 'string' && LOGIN_ERRORS.has(error)

export const LOGIN_NEEDED = 'login_needed'
export const LOGIN_NEEDED_MESSAGE = 'Claude Code has no working login. Log in to Claude, then try again (docs/user/claude-login.md).'

/** A container has one of these files at its root. */
export const readSetup = (exists: (path: string) => boolean = existsSync): LoginReport['setup'] =>
  exists('/.dockerenv') || exists('/run/.containerenv') ? 'docker' : 'computer'

const KINDS: Record<string, LoginKind> = {
  'claude.ai': 'login',
  oauth_token: 'token',
  api_key: 'api_key',
  bedrock: 'cloud',
  vertex: 'cloud',
  foundry: 'cloud',
}

/** `refused`: the login does not work. `unclear`: no answer that says so either way, for example with no network. */
export type LoginProof = 'works' | 'refused' | 'unclear'

const MINUTE_MS = 60_000
/** While a login is needed, when the next check runs on its own; the last one repeats. */
const RECHECK_MS = [1, 5, 15, 30, 60].map((minutes) => minutes * MINUTE_MS)

export type LoginWatchOptions = {
  /** What the CLI says of its login; it does not test it. */
  status: () => Promise<ClaudeLogin>
  /** Uses the login once. `subscription`: the one of `claude auth login`, whatever else is set. */
  prove: (which?: 'subscription') => Promise<LoginProof>
  setup?: LoginReport['setup']
  log: (msg: string) => void
  recheckMs?: readonly number[]
}

/**
 * Knows if Claude Code has a login that works. `auth status` finds a missing login, but says "logged in" for an expired
 * or a wrong one. Those show only when a turn fails (`refused()`), and from then on only a call that works clears them.
 */
export class LoginWatch {
  private opts: LoginWatchOptions
  private state: LoginState = 'unknown'
  private kind: LoginKind | null = null
  private plan: string | undefined
  /** A turn was refused: the status alone no longer proves anything. */
  private wasRefused = false
  private proven = false
  private lastProof: LoginProof | null = null
  private checking: Promise<LoginReport> | null = null
  private timer: NodeJS.Timeout | null = null
  private rechecks = 0
  private stopped = false
  private listeners: (() => void)[] = []

  constructor(opts: LoginWatchOptions) {
    this.opts = opts
  }

  get needed(): boolean {
    return this.state === 'needed'
  }

  report(): LoginReport {
    const setting = this.kind === 'api_key' ? 'ANTHROPIC_API_KEY' : this.kind === 'token' ? 'CLAUDE_CODE_OAUTH_TOKEN' : null
    return {
      state: this.state,
      setup: this.opts.setup ?? 'computer',
      kind: this.kind,
      setting,
      loginSource: loginSource(),
      proven: this.state === 'ok' && this.proven,
      ...(this.plan ? { plan: this.plan } : {}),
    }
  }

  /** Called each time the login works again after it was needed. */
  onWorking(listener: () => void): void {
    this.listeners.push(listener)
  }

  /** Claude Code refused the login in a turn or a job. */
  refused(): void {
    this.wasRefused = true
    this.setNeeded('Claude Code refused its login')
  }

  /** A turn or a job got an answer from Claude. */
  worked(): void {
    this.proven = true
    this.counts()
  }

  /** The login counts as one that works. */
  private counts(): void {
    this.wasRefused = false
    const before = this.state
    this.state = 'ok'
    this.rechecks = 0
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (before !== 'needed') return
    this.opts.log('claude login: works again')
    for (const listener of this.listeners) listener()
  }

  /** Asks Claude Code now. Callers at the same time share one check. */
  check(): Promise<LoginReport> {
    this.checking ??= this.ask(false).finally(() => (this.checking = null))
    return this.checking
  }

  /**
   * A check after a person signed in (`scripts/setup --claude-login`): a login that is there must also answer one short message,
   * because the status says "logged in" for one that Claude refuses too. It starts after the check that runs now, which can have
   * the state from before the sign-in. `proof`: what that message showed, or null when there was no login to try.
   */
  async prove(): Promise<{ login: LoginReport; proof: LoginProof | null }> {
    while (this.checking) await this.checking.catch(() => {})
    this.lastProof = null
    // The new login can be of another organization, with other features.
    forgetRefusedFeature()
    this.checking = this.ask(true).finally(() => (this.checking = null))
    return { login: await this.checking, proof: this.lastProof }
  }

  /**
   * Whether Claude accepts the login of `claude auth login`, while the settings or the page still have another one that wins. It
   * changes nothing here: scripts/setup asks this before it turns the other one off.
   */
  proveSubscription(): Promise<LoginProof> {
    return this.opts.prove('subscription')
  }

  /** A check that starts after the one that runs now: the credential changed, and a check that started before has the old one. */
  async recheck(): Promise<LoginReport> {
    await this.checking?.catch(() => {})
    this.proven = false
    return this.check()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private async ask(proveIt: boolean): Promise<LoginReport> {
    const status = await this.opts.status()
    if (status.state === 'out') {
      this.kind = null
      this.plan = undefined
      this.setNeeded('Claude Code has no login')
    } else {
      if (status.state === 'in') {
        this.kind = KINDS[status.method] ?? 'other'
        this.plan = status.plan
      }
      // A login that comes after a missing one is tried too: the page goes on by itself, and sends the message again.
      if (this.wasRefused || (status.state === 'in' && (proveIt || this.needed))) {
        const proof = await this.opts.prove()
        this.lastProof = proof
        // No clear answer about a login that was never refused: the status counts, as in a check that proves nothing.
        if (proof === 'works') this.worked()
        else if (proof === 'unclear' && !this.wasRefused) this.counts()
        else if (proof === 'refused' && !this.wasRefused) this.refused()
        else this.opts.log(`claude login: still ${proof === 'refused' ? 'refused' : 'not proven, the test call had no clear answer'}`)
      } else if (status.state === 'in') this.counts()
      else if (this.state !== 'needed') this.state = 'unknown'
    }
    // A check that changed nothing leaves the next one to the timer.
    if (this.needed) this.arm()
    return this.report()
  }

  private setNeeded(reason: string): void {
    if (this.state !== 'needed') {
      this.rechecks = 0
      this.opts.log(`claude login: needed, ${reason}. Claude chats show how to log in, and jobs on Claude wait (docs/user/claude-login.md)`)
    }
    this.state = 'needed'
    this.proven = false
    this.arm()
  }

  private arm(): void {
    if (this.timer || this.stopped) return
    const delays = this.opts.recheckMs ?? RECHECK_MS
    const delay = delays[Math.min(this.rechecks, delays.length - 1)]!
    this.timer = setTimeout(() => {
      this.timer = null
      this.rechecks++
      this.check().catch((err: Error) => {
        this.opts.log(`claude login: the check failed: ${err.message.split('\n')[0]}`)
        if (this.needed) this.arm()
      })
    }, delay)
    this.timer.unref()
  }
}

const PROVE_TIMEOUT_MS = 30_000

/**
 * One very short turn of the small model, without tools: only a call to Claude shows that a login works. It loads the
 * settings that chats and jobs load (agent.ts), because those can name the credential (`apiKeyHelper`). `subscription`: with none of
 * the logins of the settings or the page, so with the one of `claude auth login`.
 */
export async function proveLogin(
  cfg: Config,
  log: (msg: string) => void,
  run: typeof query = query,
  which?: 'subscription',
): Promise<LoginProof> {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), PROVE_TIMEOUT_MS)
  let proof: LoginProof = 'unclear'
  const start = featureStart()
  try {
    const small = smallTurnOptions(cfg, (line) => log(`claude login: stderr: ${line.slice(0, 500)}`), log)
    const options: Options = {
      ...small,
      ...(which === 'subscription' ? { env: withoutLogins(small.env ?? {}) } : {}),
      cwd: cfg.agentCwd,
      settingSources: ['project'],
      systemPrompt: 'Reply with OK only.',
      abortController: abort,
    }
    for await (const m of run({ prompt: 'OK?', options })) {
      if (m.type === 'assistant' && m.error) proof = isLoginError(m.error) ? 'refused' : ACCEPTED_ERRORS.has(m.error) ? 'works' : 'unclear'
      if (m.type !== 'result') continue
      // A feature that is off for the organization is refused only after the login was accepted.
      const refused = refusesOnlyContextManagement(resultError(m))
      if ((m.subtype === 'success' && !m.is_error) || refused) proof = 'works'
      // The login of `claude auth login` does not work here while another one wins.
      if (which !== 'subscription') noteRefusedFeature(resultError(m), start, log)
      break
    }
  } catch (err) {
    // After a failed result the SDK throws too; what the message said counts.
    if (proof === 'unclear') log(`claude login: the test call failed: ${(err as Error).message.split('\n')[0]}`)
  } finally {
    clearTimeout(timer)
    abort.abort()
  }
  return proof
}

export function createLoginWatch(cfg: Config, log: (msg: string) => void): LoginWatch {
  const agent = cfg.agentUser
  return new LoginWatch({
    status: () =>
      agent
        ? claudeLogin(agent.claudeExecutable, cfg.agentCwd, childEnv(), agentStatusExec(agent))
        : claudeLogin(cfg.claudeExecutable, cfg.agentCwd, childEnv()),
    prove: (which) => proveLogin(cfg, log, undefined, which),
    setup: readSetup(),
    log,
  })
}

/** Claude Code as the agent runs it: whether it runs, and its version. Read once at the start: the version changes only with a new start. */
export type ClaudeCodeState = { installed: boolean; version: string | null }

export async function readClaudeCode(cfg: Config): Promise<ClaudeCodeState> {
  const agent = cfg.agentUser
  const version = agent
    ? await claudeVersion(agent.claudeExecutable, cfg.agentCwd, childEnv(), agentStatusExec(agent))
    : await claudeVersion(cfg.claudeExecutable, cfg.agentCwd, childEnv())
  return { installed: version !== null, version }
}
