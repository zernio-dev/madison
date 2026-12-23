// The runtime of new chats, jobs, titles and rule drafts follows the wanted provider (model-choice.ts `wanted()`), once its check
// passes; /health's `running` is this switch's provider:
// MADISON_PROVIDER of the settings, else the provider chosen in the web app's page (ZERNIO-4956). Codex and Gemini are started
// the first time they are chosen, with no service restart, and stay started for the chats that run on them: a chat keeps the
// runtime its conversation started on (agent.ts). Their keys and sign-ins are their own (runtime/codex-keys.ts, codex-login.ts,
// runtime/gemini-env.ts); with none, their turns fail with a plain line, and the web app's login gate holds work and says so.

import type { CallbackTarget, Config } from '../config.ts'
import type { Provider } from '../model-choice.ts'
import type { StoredSecret } from '../zernio-key.ts'
import { codexFromEnv } from './codex-env.ts'
import { type CodexKeys, storedCodexKeys } from './codex-keys.ts'
import { geminiFromEnv } from './gemini-env.ts'

type CodexRuntime = NonNullable<ReturnType<typeof codexFromEnv>>
type GeminiRuntime = NonNullable<ReturnType<typeof geminiFromEnv>>

/** What the switch needs from the chats (agent.ts SessionManager). */
export type RuntimeHost = {
  useCodex(codex: CodexRuntime | null): void
  useGemini(gemini: GeminiRuntime['host'] | null): void
  setNewRuntime(runtime: Provider): void
  renewProcesses(): void
}

export type RuntimeSwitchOptions = {
  env: NodeJS.ProcessEnv
  cfg: Config
  log: (msg: string) => void
  version: string
  /** The web app that gives the keys typed in its page; null where there is none. */
  target: CallbackTarget | null
  /** The model of Codex (CODEX_MODEL, else the page's model of Codex), and the Codex endpoint of the page. */
  codexModel: () => string | null
  endpoint: () => string | null
  /** The page's model of Gemini (GEMINI_MODEL wins in runtime/gemini-env.ts), read at each start of the CLI. */
  geminiModel?: () => string | null
  /**
   * The check of Codex or Gemini before it first takes new work (main.ts: the MCP servers through its app-server or CLI). A
   * failure leaves new work where it was; the next choice of it checks again.
   */
  check?: (provider: 'codex' | 'gemini') => Promise<void>
  /** After new work went to another runtime (jobs.ts: the jobs that wait for a Claude login can run on it). */
  onRuntime?: (provider: Provider) => void
  /** After a typed Codex key came, changed or went (codex-login.ts: look at the sign-in again). */
  onCodexKey?: () => void
  /** Tests: a waiting time for the first answer of a typed key. */
  waitMs?: number
  /** Tests: the time limit of a check. */
  checkMs?: number
}

/**
 * A check that takes longer fails: a CLI that never answers must not hold every later choice. Above Codex's own limit of one
 * request (codex-rpc.ts), as its check makes several, and a stdio MCP server can install itself on its first start.
 */
const CHECK_MS = 300_000

export class RuntimeSwitch {
  private opts: RuntimeSwitchOptions
  private host: RuntimeHost | null = null
  /** Started runtimes: they stay while chats run on them, and stop with the service. */
  codex: CodexRuntime | null = null
  codexKeys: CodexKeys | null = null
  gemini: GeminiRuntime | null = null
  private current: Provider = 'claude'
  /** The runtimes that passed their check: only these take new work. */
  private checked = new Set<Provider>(['claude'])
  private last: Promise<Provider> = Promise.resolve('claude')
  private queued = 0

  constructor(opts: RuntimeSwitchOptions) {
    this.opts = opts
  }

  /** The chats, once they exist: the switch before it only starts runtimes (the startup check needs one before the chats). */
  attach(host: RuntimeHost): void {
    this.host = host
    if (this.codex) host.useCodex(this.codex)
    if (this.gemini) host.useGemini(this.gemini.host)
    host.setNewRuntime(this.current)
  }

  /** Whether `provider` was started and passed its check (/health reports its key source then). */
  isUp(provider: Provider): boolean {
    return this.checked.has(provider)
  }

  /** The provider of new work now. */
  get running(): Provider {
    return this.current
  }

  /**
   * New work goes to `provider` from now on, after the calls before this one. Starts its runtime the first time. A runtime that
   * cannot start (no MCP proxy) leaves new work where it was, and the error goes to the caller (the startup stops on it for a
   * provider of the settings) and to the log.
   */
  use(provider: Provider): Promise<Provider> {
    this.queued++
    const next = this.last
      .then(
        () => this.useNow(provider),
        () => this.useNow(provider),
      )
      .finally(() => this.queued--)
    this.last = next.catch(() => this.current)
    return next
  }

  /** Whether calls of use() wait behind the one that ends now: a later choice then decides what runs. */
  get busy(): boolean {
    return this.queued > 0
  }

  private async useNow(provider: Provider): Promise<Provider> {
    if (provider === 'codex') await this.startCodex()
    if (provider === 'gemini') await this.startGemini()
    if (provider !== 'claude' && !this.checked.has(provider)) {
      try {
        if (this.opts.check) await withinTime(this.opts.check(provider), this.opts.checkMs ?? CHECK_MS, `the check of ${provider}`)
      } catch (err) {
        // A runtime that fails its check (no answer in time, a program that does not start, a server it must not have) is
        // closed: the next choice of it starts a new one and checks it again, and no later choice waits on it.
        this.drop(provider)
        throw err
      }
      this.checked.add(provider)
    }
    if (provider === 'codex' && this.codex) this.codex.server.opts.model = this.opts.codexModel()
    const changed = this.current !== provider
    if (changed) this.opts.log(`provider: ${provider} runs new chats, jobs, titles and rule drafts; running chats keep theirs`)
    this.current = provider
    this.host?.setNewRuntime(provider)
    if (changed) this.opts.onRuntime?.(provider)
    return provider
  }

  /** A model choice changed: while Codex runs new work, its new threads take the model of Codex. Else nothing changes. */
  modelChanged(): void {
    if (this.current === 'codex' && this.codex) this.codex.server.opts.model = this.opts.codexModel()
  }

  private async startCodex(): Promise<void> {
    if (this.codex) return
    const { env, cfg, log, version, target } = this.opts
    const keys = storedCodexKeys(env, target, log, () => {
      this.host?.renewProcesses()
      this.opts.onCodexKey?.()
    })
    const codex = codexFromEnv({ ...env, MADISON_PROVIDER: 'codex' }, cfg, log, version, {
      keys: () => keys?.stored() ?? { openai: null, endpoint: null },
      endpoint: this.opts.endpoint,
    })
    if (!codex) throw new Error('Codex did not start')
    await keys?.start(this.opts.waitMs ?? 3_000)
    this.codexKeys = keys
    this.codex = codex
    this.host?.useCodex(codex)
  }

  private async startGemini(): Promise<void> {
    if (this.gemini) return
    const { env, cfg, log } = this.opts
    const gemini = geminiFromEnv({ ...env, MADISON_PROVIDER: 'gemini' }, cfg, log, undefined, this.opts.geminiModel)
    if (!gemini) throw new Error('Gemini did not start')
    await (gemini.key as StoredSecret | null)?.start(this.opts.waitMs ?? 3_000)
    this.gemini = gemini
    this.host?.useGemini(gemini.host)
  }

  /** Closes a started runtime that did not pass its check; its chats, if any, get the line that it does not run. */
  private drop(provider: 'codex' | 'gemini'): void {
    if (provider === 'codex' && this.codex) {
      this.codexKeys?.stop()
      void this.codex.server.stop()
      this.codex = null
      this.codexKeys = null
      this.host?.useCodex(null)
    }
    if (provider === 'gemini' && this.gemini) {
      this.gemini.key?.stop()
      this.gemini.host.close('Gemini failed its check')
      this.gemini = null
      this.host?.useGemini(null)
    }
    this.opts.log(`provider: ${provider} failed its check and is closed`)
  }

  /** Asks the web app for the typed Codex keys again now (POST /model-choice/changed). */
  askKeys(): Promise<boolean> {
    return this.codexKeys ? this.codexKeys.ask() : Promise.resolve(true)
  }

  /** Asks the web app for the typed Gemini key again now (POST /model-choice/changed). */
  askGeminiKey(): Promise<boolean> {
    return this.gemini?.key ? this.gemini.key.ask() : Promise.resolve(true)
  }

  stop(): void {
    this.codexKeys?.stop()
    this.gemini?.key?.stop()
    void this.codex?.server.stop()
    this.gemini?.host.close()
  }
}

function withinTime<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000} s`)), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}
