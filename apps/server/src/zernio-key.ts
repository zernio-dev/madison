// The Zernio key that a person typed in the web app of a self-hosted Madison. The web app keeps it sealed in its database,
// which this service cannot reach, and gives it to this service over the callback route. It stays in this process's memory:
// the MCP proxy and the calls for staged ad changes use it. It is never in the environment, a file or a log, and never
// goes to the CLI: without the MCP proxy (mcp-proxy.ts) the CLI would get it, so then it is not asked for.

import { ANTHROPIC_KEY_PATTERN } from '@madison/errors/anthropic-key'
import { loginInSettings, useAnthropicKey, useOwnLogin } from './anthropic-key.ts'
import type { CallbackTarget, Config } from './config.ts'
import { mcpEnv, zernioApiOf } from './config.ts'
import { loadMcpServers } from './mcp.ts'

/** After a question with no answer: the web app can start after this service. */
const RETRY_MS = 5_000
/** After an answer: the web app says when the key changes; this is for a message that got lost. */
const AGAIN_MS = 5 * 60_000
const TIMEOUT_MS = 10_000

type Log = (msg: string) => void

/** Makes every new process and every proxied call use `key`; null takes the key away. */
export function useZernioKey(
  cfg: Pick<Config, 'mcp' | 'mcpProxy' | 'zernioApiKey' | 'zernioApi'>,
  key: string | null,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const next = loadMcpServers(undefined, mcpEnv({ ...env, ZERNIO_API_KEY: key ?? undefined }))
  // The config object stays the same one: chats, jobs and the startup check all hold it.
  cfg.mcp.servers = next.servers
  cfg.mcp.skipped = next.skipped
  cfg.mcpProxy?.setServers(next.servers)
  cfg.zernioApiKey = key
  cfg.zernioApi = zernioApiOf(next)
}

/** What the web app's 404 says when it stores no secret of this kind (`api/internal/madison/anthropic-key/route.ts`). */
const NOT_STORED = 'stores no key'

/**
 * Asks the web app for one secret that a person typed in it, over the callback route, and keeps it for as long as the web app
 * has it. The Zernio key and the Anthropic API key (`anthropic-key.ts`) both come this way: `route` is the web app's internal
 * route, `field` the name in its answer, `label` what the log calls it.
 */
export class StoredSecret {
  private route: string
  private field: string
  private label: string
  private notFoundIsNone: boolean
  private accept: RegExp | null
  private read: ((body: Record<string, unknown>) => unknown) | null
  private target: CallbackTarget
  private use: (key: string | null) => void
  private log: Log
  private fetchImpl: typeof fetch
  private current: string | null = null
  /** Said in the log that the web app gives no answer, until it gives one. */
  private saidNoAnswer = false
  /** The questions run one after the other, so an older answer never replaces a newer one. */
  private last: Promise<unknown> = Promise.resolve()
  private timer: NodeJS.Timeout | null = null
  private stopped = false

  constructor(opts: {
    target: CallbackTarget
    use: (key: string | null) => void
    log: Log
    fetchImpl?: typeof fetch
    route?: string
    field?: string
    label?: string
    notFoundIsNone?: boolean
    accept?: RegExp
    /** In place of `field`: the secret from the whole answer, as one string (null for none); it throws on a wrong form. */
    read?: (body: Record<string, unknown>) => unknown
  }) {
    this.route = opts.route ?? 'zernio-key'
    this.field = opts.field ?? 'key'
    this.label = opts.label ?? 'zernio key'
    this.notFoundIsNone = opts.notFoundIsNone ?? false
    this.accept = opts.accept ?? null
    this.read = opts.read ?? null
    this.target = opts.target
    this.use = opts.use
    this.log = opts.log
    this.fetchImpl = opts.fetchImpl ?? fetch
  }

  /** Asks the web app, after the questions before this one, and later again. False when it gives no answer: the key stays as it is. */
  ask(): Promise<boolean> {
    const answer: Promise<boolean> = this.last
      .then(() => this.askNow())
      .then((answered) => {
        // Not when a newer question waits already: they would pile up behind a web app that hangs.
        if (this.last === answer) this.askIn(answered ? AGAIN_MS : RETRY_MS)
        return answered
      })
    this.last = answer
    return answer
  }

  private askIn(ms: number): void {
    if (this.timer) clearTimeout(this.timer)
    if (this.stopped) return
    this.timer = setTimeout(() => void this.ask(), ms)
    this.timer.unref()
  }

  private async askNow(): Promise<boolean> {
    try {
      const res = await this.fetchImpl(`${this.target.baseUrl}/api/internal/madison/${this.route}`, {
        headers: { authorization: `Bearer ${this.target.token ?? ''}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      })
      // The web app of an install that is not self-hosted says in its own words that it stores none: that is an answer. Any other 404
      // (a redeploy gap, an old build, a proxy) is no answer, so the key that is held stays.
      const key = this.notFoundIsNone && res.status === 404 && (await res.text()).includes(NOT_STORED) ? null : await this.readAnswer(res)
      if (key !== null && (typeof key !== 'string' || key === '' || (this.accept && !this.accept.test(key))))
        throw new Error('answered in an unknown form')
      if (key !== this.current) {
        this.use(key)
        this.current = key
        this.log(key === null ? `${this.label}: the web app has none` : `${this.label}: got the one that a person typed in the web app`)
      }
      this.saidNoAnswer = false
      return true
    } catch (err) {
      // Only the kind of failure: the text of a parse error can hold a piece of the answer.
      if (!this.saidNoAnswer)
        this.log(
          `${this.label}: the web app gave no answer, asking again (${err instanceof SyntaxError ? 'not JSON' : (err as Error).message})`,
        )
      this.saidNoAnswer = true
      return false
    }
  }

  private async readAnswer(res: Response): Promise<unknown> {
    if (!res.ok) throw new Error(`answered ${res.status}`)
    const body = (await res.json()) as Record<string, unknown>
    if (body === null || typeof body !== 'object') throw new Error('answered in an unknown form')
    return this.read ? this.read(body) : body[this.field]
  }

  /** The first question. Resolves after it, or after `waitMs` when the web app takes longer. */
  async start(waitMs: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      this.ask(),
      new Promise((resolve) => {
        timer = setTimeout(resolve, waitMs)
      }),
    ])
    clearTimeout(timer)
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
  }
}

export { StoredSecret as StoredZernioKey }

/** Null where the settings have a key, which always wins, or where the CLI or nobody could be given the stored one. */
export function storedZernioKey(cfg: Config, log: Log, onChange: () => void = () => {}): StoredSecret | null {
  const target = cfg.callbackApps.madison
  if (cfg.zernioApiKey || !cfg.mcpProxy || !target) return null
  const use = (key: string | null) => {
    useZernioKey(cfg, key)
    // Also for a replaced key: a running chat has an MCP session of the old one, and maybe other tools.
    onChange()
  }
  return new StoredSecret({ target, use, log })
}

/**
 * Asks the web app for the Anthropic API key that a person typed in it, now and later. Null where the settings have a Claude login
 * (they win), where no web app is set up to ask, or where Claude Code runs as another user with a login of its own. `onChange`
 * runs after a different key is taken, or after it is gone (a running Claude Code process has the old one).
 */
export function storedAnthropicKey(
  cfg: Pick<Config, 'callbackApps'> & { agentUser?: { login: string } | null },
  log: Log,
  onChange: () => void = () => {},
  env: NodeJS.ProcessEnv = process.env,
): StoredSecret | null {
  const target = cfg.callbackApps.madison
  // With AGENT_USER and the user's own login, no key reaches Claude Code (agent-user.ts: `loginEnv`): that login wins.
  useOwnLogin(!!cfg.agentUser && cfg.agentUser.login !== 'service')
  if (loginInSettings(env) || !target) return null
  const use = (key: string | null) => {
    useAnthropicKey(key)
    onChange()
  }
  return new StoredSecret({
    target,
    use,
    log,
    route: 'anthropic-key',
    field: 'key',
    label: 'anthropic key',
    notFoundIsNone: true,
    // The rule of the web app: a value of another form is never put in an environment.
    accept: ANTHROPIC_KEY_PATTERN,
  })
}
