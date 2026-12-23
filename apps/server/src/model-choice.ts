// The model provider and model that the owner of a self-hosted Madison chose in the web app (ZERNIO-4971, docs/user/model-providers.md).
// The web app keeps the choice in its database, which this service cannot reach, and gives it over the callback route
// (`api/internal/madison/model-choice`), the way it gives the Zernio key (zernio-key.ts). No key is in it.
//
// The settings win: MADISON_PROVIDER over the provider of the page, and the model setting of each provider over its model:
// DEFAULT_MODEL and JOB_MODEL are Claude's, CODEX_MODEL is Codex's, GEMINI_MODEL is Gemini's. The page's provider runs when it
// is available (RUNTIME_PROVIDERS: Codex and Gemini need the MCP proxy, runtime/switch.ts starts them); another choice is
// reported as chosen, and Claude runs: the model of another provider never goes to Claude.

import type { CallbackTarget, Config } from './config.ts'

const PROVIDERS = ['claude', 'codex', 'gemini'] as const
export type Provider = (typeof PROVIDERS)[number]

/** The providers that a page's choice runs with no MCP proxy: Codex and Gemini need it (runtime/proxy-runtime). */
const AVAILABLE_PROVIDERS: readonly Provider[] = ['claude']
/** The providers that a page's choice runs with the MCP proxy on (runtime/switch.ts starts them on the first choice). */
export const RUNTIME_PROVIDERS: readonly Provider[] = ['claude', 'codex', 'gemini']
/** The providers that run when MADISON_PROVIDER of the settings names them (a missing MCP proxy stops the service then). */
const SETTINGS_PROVIDERS: readonly Provider[] = ['claude', 'codex', 'gemini']

const isProvider = (value: unknown): value is Provider => typeof value === 'string' && (PROVIDERS as readonly string[]).includes(value)

/** The rule of the web app (`MODEL_ID_PATTERN`): nothing that a shell or a config file reads in another way. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/
const ENDPOINT_URL_MAX = 2048

export type ModelChoice = { provider: Provider; model: string | null; endpointUrl: string | null }

/** What `GET /health` says (field `provider`). Never a key, a URL or a line that a program printed. */
export type ProviderReport = {
  chosen: Provider
  chosenFrom: 'settings' | 'app' | null
  running: Provider
  available: Provider[]
  model: string | null
  modelFrom: 'settings' | 'app' | null
  /** OPENAI_API_KEY, GEMINI_API_KEY and OPENAI_BASE_URL (the custom endpoint) of the settings, which win over the page. */
  keysInSettings: { openai: boolean; gemini: boolean; endpoint: boolean }
  /** Whether a choice of the page can start another provider; else switchNeeds says why, in one plain line for the page. */
  canSwitch: boolean
  switchNeeds: string | null
  /**
   * The chosen provider did not pass its start check, and `running` names the one that runs instead: one plain line for the
   * page, never the error (the service log has it). Null otherwise. While Madison tries it again, `starting` names it too.
   */
  startFailed: string | null
  /** The chosen provider while its runtime starts and is checked (`running` is still the one before), else null. */
  starting: Provider | null
}

const NAMES: Record<Provider, string> = { claude: 'Claude', codex: 'OpenAI (Codex)', gemini: 'Gemini' }

const NEEDS_PROXY = 'OpenAI and Gemini need AGENT_MCP_PROXY=on and AGENT_USER in .env (docs/user/agent-user.md).'
const NEEDS_NO_SETTING = 'MADISON_PROVIDER in .env chooses the provider: remove it there to choose in this page.'

/** An answer of the web app in another form is no answer: the choice that is held stays. */
export function parseChoice(value: unknown): ModelChoice | null {
  if (!value || typeof value !== 'object') return null
  const { provider, model, endpointUrl } = value as Record<string, unknown>
  if (!isProvider(provider)) return null
  if (model !== null && model !== undefined && (typeof model !== 'string' || !MODEL_ID.test(model))) return null
  if (endpointUrl !== null && endpointUrl !== undefined) {
    if (typeof endpointUrl !== 'string' || endpointUrl.length > ENDPOINT_URL_MAX || !endpointUrl.startsWith('https://')) return null
    if (provider !== 'codex') return null
  }
  return { provider, model: (model as string | null | undefined) ?? null, endpointUrl: (endpointUrl as string | null | undefined) ?? null }
}

const set = (value: string | undefined): string | null => value?.trim() || null

/**
 * The provider that this service runs, and the Claude models of new chats and jobs, from the settings and the page's choice.
 * `env` is this service's own environment, as config.ts read it.
 */
export function resolveChoice(
  choice: ModelChoice | null,
  env: NodeJS.ProcessEnv,
  available: readonly Provider[] = AVAILABLE_PROVIDERS,
  /** The Claude model the page chose last: Claude's chats keep it while another provider is chosen. */
  lastClaudeModel: string | null = null,
): { report: ProviderReport; defaultModel: string | null; jobModel: string | null } {
  const fromSettings = set(env.MADISON_PROVIDER)
  const settingsProvider = isProvider(fromSettings) ? fromSettings : null
  const chosen = settingsProvider ?? choice?.provider ?? 'claude'
  const chosenFrom = settingsProvider ? 'settings' : choice ? 'app' : null
  const running: Provider =
    settingsProvider && SETTINGS_PROVIDERS.includes(settingsProvider) ? settingsProvider : available.includes(chosen) ? chosen : 'claude'
  // The page's model is for the provider it was chosen with, and only while that provider is the chosen one. While the settings
  // choose Codex, its runtime reads CODEX_MODEL only, so the page's model is not reported as the one that runs.
  const appModel = choice && choice.provider === chosen && (chosen === 'claude' || !settingsProvider) ? choice.model : null
  // Each provider's own model setting: DEFAULT_MODEL is Claude's, CODEX_MODEL is Codex's, GEMINI_MODEL is Gemini's.
  const settingsModel = set(chosen === 'claude' ? env.DEFAULT_MODEL : chosen === 'codex' ? env.CODEX_MODEL : env.GEMINI_MODEL)
  const model = settingsModel ?? appModel
  // The Claude models of new chats and jobs: DEFAULT_MODEL, else the page's model when Claude is the chosen one. A model of
  // another provider never goes to Claude, also while Claude only stands in.
  // While another provider runs, the Claude chats that still run keep the page's last Claude model; while Claude only stands
  // in for a provider that cannot run, it takes the default, as before.
  const defaultModel =
    set(env.DEFAULT_MODEL) ?? (chosen === 'claude' ? appModel : !settingsProvider && running !== 'claude' ? lastClaudeModel : null)
  const others = available.includes('codex') && available.includes('gemini')
  return {
    report: {
      chosen,
      chosenFrom,
      running,
      available: [...available],
      model,
      modelFrom: settingsModel ? 'settings' : appModel ? 'app' : null,
      keysInSettings: {
        openai: Boolean(set(env.OPENAI_API_KEY)),
        gemini: Boolean(set(env.GEMINI_API_KEY)),
        endpoint: Boolean(set(env.OPENAI_BASE_URL)),
      },
      canSwitch: !settingsProvider && others,
      switchNeeds: settingsProvider ? NEEDS_NO_SETTING : others ? null : NEEDS_PROXY,
      startFailed: null,
      starting: null,
    },
    defaultModel,
    jobModel: set(env.JOB_MODEL) ?? defaultModel,
  }
}

/** After a question with no answer: the web app can start after this service. */
const RETRY_MS = 5_000
/** After an answer: the web app says when the choice changes; this is for a message that got lost. */
const AGAIN_MS = 5 * 60_000
const TIMEOUT_MS = 10_000
/** What the web app's 404 says when it stores no choice: an install that is not self-hosted. */
const NOT_STORED = 'stores no choice'

type Log = (msg: string) => void

/**
 * Asks the web app for the choice, now and later, and applies it to `cfg` (the Claude models of new chats and jobs). `onChange` runs
 * when the Claude model of new chats changes: a running process has the old one.
 */
export class ModelChoiceWatch {
  private target: CallbackTarget | null
  private cfg: Pick<Config, 'defaultModel' | 'jobModel'>
  private env: NodeJS.ProcessEnv
  private log: Log
  private fetchImpl: typeof fetch
  private onChange: () => void
  private onProvider: (provider: Provider, retry: boolean) => void
  private runningNow: (() => Provider) | null
  /** Why the provider the choice names does not run (ran into its check), until it runs or another is chosen. */
  private failedLine: string | null = null
  /** A try again of the failed wanted provider runs: /health says it starts, and keeps the failure line until it passes. */
  private retryRuns = false
  private available: readonly Provider[]
  /** The resolved choice. Its `report.running` is the wanted provider (wanted()); report() puts the one that runs in its place. */
  private current: ReturnType<typeof resolveChoice>
  /** The custom endpoint chosen in the page with Codex, or null (runtime/codex-keys.ts: which key Codex uses). */
  private endpoint: string | null = null
  /** The model the page chose last with each provider: a choice of another provider keeps it for the chats that run on it. */
  private models = new Map<Provider, string | null>()
  private saidNoAnswer = false
  private last: Promise<unknown> = Promise.resolve()
  private timer: NodeJS.Timeout | null = null
  private stopped = false

  constructor(opts: {
    target: CallbackTarget | null
    cfg: Pick<Config, 'defaultModel' | 'jobModel'>
    log: Log
    env?: NodeJS.ProcessEnv
    fetchImpl?: typeof fetch
    onChange?: () => void
    /**
     * After the provider the choice names changed (`wanted()`): new chats, jobs, titles and drafts are to go to it. `retry`: the
     * same one again, which does not run yet (its check failed); each answer of the web app tries it again.
     */
    onProvider?: (provider: Provider, retry: boolean) => void
    /** The provider that runs new work now (runtime/switch.ts): /health reports it as `running`. The wanted one when left out. */
    runningNow?: () => Provider
    /** The providers a page's choice runs (RUNTIME_PROVIDERS with the MCP proxy); Claude only when left out. */
    available?: readonly Provider[]
  }) {
    this.target = opts.target
    this.cfg = opts.cfg
    this.env = opts.env ?? process.env
    this.log = opts.log
    this.fetchImpl = opts.fetchImpl ?? fetch
    this.onChange = opts.onChange ?? (() => {})
    this.onProvider = opts.onProvider ?? (() => {})
    this.runningNow = opts.runningNow ?? null
    this.available = opts.available ?? AVAILABLE_PROVIDERS
    this.current = this.apply(null)
  }

  /**
   * What /health says: `running` is the provider that runs now (never one whose check has not passed), `starting` the chosen one
   * while it starts, `startFailed` why it does not run.
   */
  report(): ProviderReport {
    const report = this.current.report
    const now = this.runningNow ? this.runningNow() : report.running
    const pending = now !== report.running
    return {
      ...report,
      running: now,
      starting: pending && (!this.failedLine || this.retryRuns) ? report.running : null,
      startFailed: pending ? this.failedLine : null,
    }
  }

  /**
   * A try again of the wanted provider starts: /health says it starts, and keeps the failure line (a check that hangs would
   * hide it each time), until failed() says it failed again.
   */
  retrying(): void {
    this.retryRuns = true
  }

  /** The provider the settings and the page's choice name, which runs once its check passes. */
  wanted(): Provider {
    return this.current.report.running
  }

  /**
   * The model the page chose last with `provider`, or null (CODEX_MODEL and GEMINI_MODEL win). A later choice of another provider
   * keeps it: the chats that still run on `provider` never get a model of another one.
   */
  appModel(provider: Provider): string | null {
    // While MADISON_PROVIDER chooses, the runtimes take their models from the settings only, as /health says.
    if (this.current.report.chosenFrom === 'settings') return null
    return this.models.get(provider) ?? null
  }

  /**
   * The wanted provider did not pass its start check (runtime/switch.ts): /health says so until it runs or another is chosen. The
   * next answer of the web app tries it again.
   */
  failed(): void {
    const wanted = this.current.report.running
    const now = this.runningNow ? this.runningNow() : 'claude'
    if (now === wanted) return
    this.retryRuns = false
    this.failedLine = `${NAMES[wanted]} did not pass its start check, so Madison keeps ${NAMES[now]}. Madison tries it again by itself; the service log says why.`
    this.log(`model choice: ${wanted} did not start, ${now} runs`)
  }

  /** The custom endpoint chosen in the page with Codex, or null. Never in a report: an address can name a private gateway. */
  endpointUrl(): string | null {
    return this.endpoint
  }

  private apply(choice: ModelChoice | null): ReturnType<typeof resolveChoice> {
    const next = resolveChoice(choice, this.env, this.available, this.models.get('claude') ?? null)
    this.cfg.defaultModel = next.defaultModel
    this.cfg.jobModel = next.jobModel
    return next
  }

  /** Asks the web app, after the questions before this one, and later again. False when it gives no answer: the choice stays. */
  ask(): Promise<boolean> {
    const answer: Promise<boolean> = this.last
      .then(() => this.askNow())
      .then((answered) => {
        if (this.last === answer) this.askIn(answered ? AGAIN_MS : RETRY_MS)
        return answered
      })
    this.last = answer
    return answer
  }

  private askIn(ms: number): void {
    if (this.timer) clearTimeout(this.timer)
    if (this.stopped || !this.target) return
    this.timer = setTimeout(() => void this.ask(), ms)
    this.timer.unref()
  }

  private async askNow(): Promise<boolean> {
    if (!this.target) return false
    try {
      const res = await this.fetchImpl(`${this.target.baseUrl}/api/internal/madison/model-choice`, {
        headers: { authorization: `Bearer ${this.target.token ?? ''}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      })
      let choice: ModelChoice | null
      if (res.status === 404 && (await res.text()).includes(NOT_STORED)) choice = null
      else {
        if (!res.ok) throw new Error(`answered ${res.status}`)
        choice = parseChoice(((await res.json()) as Record<string, unknown>).choice)
        if (!choice) throw new Error('answered in an unknown form')
      }
      this.take(choice)
      this.saidNoAnswer = false
      return true
    } catch (err) {
      if (!this.saidNoAnswer)
        this.log(
          `model choice: the web app gave no answer, asking again (${err instanceof SyntaxError ? 'not JSON' : (err as Error).message})`,
        )
      this.saidNoAnswer = true
      return false
    }
  }

  private take(choice: ModelChoice | null): void {
    const before = this.current
    const endpointBefore = this.endpoint
    if (choice) this.models.set(choice.provider, choice.model)
    this.current = this.apply(choice)
    // Set only by a choice of Codex while Codex runs. Another choice keeps it: the chats that run on Codex go on to the same
    // endpoint, never to OpenAI with the ChatGPT login or another key (runtime/codex-keys.ts). On Claude it stays null.
    if (choice?.provider === 'codex' && this.current.report.running === 'codex') this.endpoint = choice.endpointUrl
    const { chosen, running, model } = this.current.report
    if (before.report.chosen !== chosen || before.report.model !== model || before.report.running !== running)
      this.log(
        `model choice: ${chosen}${running === chosen ? '' : ` (not available yet: ${running} runs)`}, model ${model ?? 'the default'}`,
      )
    // The provider first (runtime/switch.ts): new work goes to it once its check passes. One that did not pass is tried again.
    if (before.report.running !== running) {
      this.failedLine = null
      this.retryRuns = false
      this.onProvider(running, false)
    } else if (this.runningNow && this.runningNow() !== running) this.onProvider(running, true)
    // A new endpoint changes which key Codex starts with (runtime/codex-keys.ts): the processes that run have the old one. A new
    // model of Codex or Gemini while it runs: its next processes take it. Claude's models are defaultModel and jobModel.
    if (
      (running !== 'claude' && running === chosen && before.report.model !== model) ||
      before.defaultModel !== this.current.defaultModel ||
      before.jobModel !== this.current.jobModel ||
      endpointBefore !== this.endpoint
    )
      this.onChange()
  }

  /** The first question. Resolves after it, or after `waitMs` when the web app takes longer. */
  async start(waitMs: number): Promise<void> {
    if (!this.target) return
    let timer: NodeJS.Timeout | undefined
    await Promise.race([this.ask(), new Promise((resolve) => (timer = setTimeout(resolve, waitMs)))])
    clearTimeout(timer)
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
  }
}
