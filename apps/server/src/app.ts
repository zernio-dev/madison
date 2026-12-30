import { createHash, timingSafeEqual } from 'node:crypto'
import { customHeaders, customUrl } from '@madison/chat-tools'
import { Hono } from 'hono'
import { PROXY_PATH } from './mcp-proxy.ts'
import { streamSSE } from 'hono/streaming'
import { adChangeBatches, type AdChangeBatches, ON_ITS_WAY } from './ad-change-batches.ts'
import { adChangesClient, stagedChangeIdsOf, type AdChangesClient } from './ad-changes.ts'
import type { SessionManager } from './agent.ts'
import { APP_CHATS_ONLY, appMessageText } from './app-chats.ts'
import { AccountsError, isAdPlatform, readAdAccount, readCompanyName, type AdPlatform, type CompanyAccounts } from './company-accounts.ts'
import { selfHosted } from './features.ts'
import { readAssetFile, readBrainText } from './asset-file.ts'
import { TransferError, type BrainTransfer } from './brain-transfer.ts'
import { brainReader } from './brain.ts'
import { readCatalog, withTokenNote } from './catalog.ts'
import type { CodexDeviceSignIn, CodexLoginWatch } from './codex-login.ts'
import type { Config } from './config.ts'
import { IMAGE_HEADERS } from './chat-images.ts'
import { decodeImage } from './images.ts'
import type { JobRunner } from './jobs.ts'
import type { LastCalls } from './last-calls.ts'
import { type ModelChoiceWatch, type Provider, providerName } from './model-choice.ts'
import type { ClaudeCodeState, LoginWatch } from './login.ts'
import { liveFolder } from './overlay.ts'
import {
  isId,
  parseTitle,
  parseChatModel,
  parseCreateJob,
  parseCreateSession,
  parseMessage,
  parseMode,
  parseOpenRouterModel,
  parseReply,
  parseRewind,
  parseRuleDraft,
  parseAdChangeBatch,
  parseAdChangeDecision,
  parseAdChangeResults,
  parseStagedDecision,
} from './schema.ts'
import type { OpenRouterSetup } from './runtime/openrouter-setup.ts'
import type { Store } from './store.ts'
import { RULE_CONTEXT_MAX_CHARS, ruleDraftWriter, type RuleDraftWriter } from './rule-draft.ts'
import { titleWriter, type TitleWriter } from './titles.ts'
import { CHAT_CLOSED, conflict, HttpError, invalid, notFound, type AgentEvent, type Session } from './types.ts'
import { ZIP_LIMITS } from './zip.ts'
import type { StoredSecret } from './zernio-key.ts'

export type Deps = {
  store: Store
  manager: SessionManager
  jobs: JobRunner
  cfg: Config
  version: string
  log: (msg: string) => void
  /** Lists and decides staged ad changes on Zernio; defaults to a client on the service's Zernio key. */
  adChanges?: AdChangesClient
  /** Sends the changes that a person confirmed together (`adChangeSender`). */
  adBatches?: AdChangeBatches
  /** Writes a chat title; defaults to one turn of a small model, with the same Claude login as the chats. */
  titles?: TitleWriter
  /** Writes one rule draft from a person's words; defaults to one run with no tools, with the same Claude login as the chats. */
  ruleDrafts?: RuleDraftWriter
  /** The state of the Claude login, for `GET /health` and `POST /login/check`. */
  login?: LoginWatch
  /** Claude Code as this service runs it, for `GET /health`: the first page of the web app shows it. */
  claudeCode?: ClaudeCodeState
  /** Writes the ad accounts of the company's madison.yaml; null without a company folder. */
  accounts?: CompanyAccounts | null
  /** The export and the import of the company brain as a zip; null without a company folder. A self-hosted install only. */
  brain?: BrainTransfer | null
  /** The Zernio key that a person typed in the web app; null where the settings have one. */
  zernioKey?: Pick<StoredSecret, 'ask'> | null
  /** The person's own MCP servers, asked again by `POST /mcp-servers/changed`; null when the feature is off. */
  customServers?: Pick<StoredSecret, 'ask'> | null
  /** The Anthropic API key that a person typed in the web app; null where the settings have a Claude login. */
  anthropicKey?: Pick<StoredSecret, 'ask'> | null
  /** The model provider and model chosen in the web app, for `GET /health` and `POST /model-choice/changed`. */
  modelChoice?: Pick<ModelChoiceWatch, 'ask' | 'report'> | null
  /**
   * The runtimes of chats that run on another provider than new work (runtime/switch.ts): whether this Madison can run one, and its start.
   * Only Claude when left out.
   */
  chatRuntimes?: { canRun: (provider: Provider) => boolean; ensure: (provider: Provider) => Promise<void> } | null
  /** The name of each provider's own default model, where the service knows it, for `GET /health`. */
  defaultModels?: (() => Partial<Record<Provider, string | null>>) | null
  /** Tests: how long a message waits for the start of its runtime. */
  runtimeWaitMs?: number
  /** The ChatGPT sign-in of Codex, for `GET /health` and `POST /codex-login/check`. */
  codexLogin?: Pick<CodexLoginWatch, 'check' | 'report' | 'keyRefused' | 'refusedLogin' | 'signInCommand'> | null
  /** On a Codex install: where its API key comes from (runtime/codex-keys.ts), for `GET /health`. */
  /** Undefined while Codex is not started: /health then has no codexKey. */
  codexKey?: (() => 'settings' | 'app' | null | undefined) | null
  /** On a Codex install: whether Codex goes to a custom endpoint (never its address); undefined while Codex is not started. */
  codexEndpoint?: (() => boolean | undefined) | null
  /** On a Codex install: the keys typed in the web app, asked again by `POST /model-choice/changed`. */
  codexKeys?: { ask(): Promise<boolean> } | null
  /** On a Gemini install: where its API key comes from (runtime/gemini-env.ts), for `GET /health`. */
  geminiKey?: (() => 'settings' | 'app' | null | undefined) | null
  /** On a Gemini install: the key typed in the web app, asked again by `POST /model-choice/changed`. */
  geminiKeys?: { ask(): Promise<boolean> } | null
  /** OpenRouter (runtime/openrouter-setup.ts); left out while its switch is off, and then nothing names it. */
  openRouter?: Pick<OpenRouterSetup, 'health' | 'askKey' | 'choice'> | null
  /** What the last call with each API key ended in, for `GET /health`. */
  lastCalls?: Pick<LastCalls, 'report'> | null
  /** The device sign-in of Codex that the page starts with a button (`/codex-login/device`). Only the link and the code come back. */
  codexDeviceSignIn?: Pick<CodexDeviceSignIn, 'start' | 'report' | 'cancel'> | null
  /** The environment that says whether this is a self-hosted install (MADISON_AUTH=local). */
  env?: Record<string, string | undefined>
}

const EVENTS_PAGE = 500
/** Less than the web app waits for a message (services/agent-client.ts). The start goes on after it. */
const RUNTIME_WAIT_MS = 40_000
/** The events that one stream may hold for a reader that is slow. */
const STREAM_WAITING_MAX = 10_000

const sha = (s: string) => createHash('sha256').update(s).digest()

/** Room for five 4 MB images as base64, plus text. */
const MAX_BODY_BYTES = 32 * 1024 * 1024

/** Parses the JSON body; an empty body is an error. */
async function readJson(req: Request): Promise<unknown> {
  if (Number(req.headers.get('content-length') ?? '0') > MAX_BODY_BYTES) throw invalid('request body is too large')
  let raw: ArrayBuffer
  try {
    raw = await req.arrayBuffer()
  } catch {
    throw invalid('could not read request body')
  }
  if (raw.byteLength > MAX_BODY_BYTES) throw invalid('request body is too large')
  try {
    return JSON.parse(Buffer.from(raw).toString('utf8'))
  } catch {
    throw invalid('body must be JSON')
  }
}

const DISK_FULL = 'The disk of this Madison is full. Make room, then try again.'
/** A write that found no room, of a file or of the database (SQLite's code 13). */
const isDiskFull = (err: Error): boolean => (err as { code?: unknown }).code === 'ENOSPC' || (err as { errcode?: unknown }).errcode === 13

/** The raw body, at most `max` bytes: a longer one is refused before all of it is read. */
async function readBytes(req: Request, max: number): Promise<Buffer> {
  const tooBig = () => invalid(`the file is bigger than ${Math.round(max / 1024 / 1024)} MB`)
  if (Number(req.headers.get('content-length') ?? '0') > max) throw tooBig()
  const chunks: Buffer[] = []
  let length = 0
  const reader = req.body?.getReader()
  if (!reader) throw invalid('the request has no file')
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > max) {
        await reader.cancel().catch(() => {})
        throw tooBig()
      }
      chunks.push(Buffer.from(value))
    }
  } catch (err) {
    if (err instanceof HttpError) throw err
    throw invalid('could not read request body')
  }
  if (length === 0) throw invalid('the request has no file')
  return Buffer.concat(chunks, length)
}

/** With the key and the API version of now: a person can replace the key in the web app. Until then it is one client, which keeps the platform ids that it read. */
export function currentAdChanges(
  cfg: Pick<Config, 'zernioApiKey' | 'zernioApi'>,
  make: typeof adChangesClient = adChangesClient,
): AdChangesClient {
  let held: { apiKey: string | null; api: Config['zernioApi']; client: AdChangesClient } | null = null
  const client = (): AdChangesClient => {
    const { zernioApiKey: apiKey, zernioApi: api } = cfg
    if (held?.apiKey !== apiKey || held.api !== api) held = { apiKey, api, client: make({ apiKey, api }) }
    return held.client
  }
  return {
    listStaged: (only) => client().listStaged(only),
    campaignsOf: (id) => client().campaignsOf(id),
    decide: (id, decision, seen) => client().decide(id, decision, seen),
    results: (confirms) => client().results(confirms),
    compare: (asked) => client().compare(asked),
    get together() {
      return client().together
    },
  }
}

/** The batches of this service, with a timer. `run` on it goes on with those that the last stop left. */
export function adChangeSender({
  store,
  adChanges,
  log,
}: {
  store: Pick<Store, 'adBatches' | 'keepAdBatch' | 'dropAdBatches'>
  adChanges: AdChangesClient
  log: (msg: string) => void
}): AdChangeBatches {
  let timer: NodeJS.Timeout | undefined
  const batches = adChangeBatches({
    store,
    client: async () => adChanges,
    log,
    wake: (at) => {
      clearTimeout(timer)
      timer = setTimeout(() => void batches.run(), Math.max(0, at - Date.now()))
      timer.unref()
    },
  })
  return batches
}

export function createApp({
  store,
  manager,
  jobs,
  cfg,
  version,
  log,
  adChanges = currentAdChanges(cfg),
  adBatches = adChangeSender({ store, adChanges, log }),
  titles = titleWriter(cfg, log),
  login,
  ruleDrafts = ruleDraftWriter(cfg, log, login ?? null),
  claudeCode,
  accounts = null,
  brain = null,
  zernioKey = null,
  customServers = null,
  anthropicKey = null,
  modelChoice = null,
  chatRuntimes = null,
  defaultModels = null,
  runtimeWaitMs = RUNTIME_WAIT_MS,
  codexLogin = null,
  codexKey = null,
  codexEndpoint = null,
  codexKeys = null,
  geminiKey = null,
  geminiKeys = null,
  openRouter = null,
  lastCalls = null,
  codexDeviceSignIn = null,
  env = process.env,
}: Deps): Hono {
  const app = new Hono()
  const expected = sha(`Bearer ${cfg.token}`)

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
    }
    log(`unhandled error on ${c.req.method} ${c.req.path}: ${(err as Error).stack}`)
    if (isDiskFull(err)) return c.json({ error: { code: 'busy', message: DISK_FULL } }, 503)
    return c.json({ error: { code: 'internal', message: 'internal error' } }, 500)
  })
  app.notFound((c) => c.json({ error: { code: 'not_found', message: 'no such route' } }, 404))

  app.get('/health', (c) =>
    c.json({
      ok: true,
      version,
      liveSessions: manager.liveCount,
      queuedTurns: manager.queuedTurns,
      zernioKey: Boolean(cfg.zernioApiKey),
      ...(login ? { login: login.report() } : {}),
      ...(claudeCode ? { claudeCode } : {}),
      ...(modelChoice ? { provider: modelChoice.report() } : {}),
      ...(defaultModels ? { defaultModels: defaultModels() } : {}),
      ...(codexLogin ? { codexLogin: codexLogin.report() } : {}),
      // With `codexLogin: 'refused'`: which login of `codex login` Codex refused, 'chatgpt' (expired or revoked) or 'api_key' (the
      // key that `codex login --with-api-key` saved). Missing otherwise.
      ...(codexLogin?.refusedLogin?.() ? { codexLoginRefused: codexLogin.refusedLogin() } : {}),
      // On a Codex install: where its API key comes from ('settings': OPENAI_API_KEY, 'app': typed in the page), or null for the
      // ChatGPT login. Never the key.
      ...(codexKey?.() !== undefined ? { codexKey: codexKey!() } : {}),
      // On a Codex install that goes to a custom endpoint (OPENAI_BASE_URL, or the page's): true. Never the address. With
      // `codexKey: null` the endpoint has no key: each turn fails, and the ChatGPT sign-in is not used.
      ...(codexKey?.() !== undefined && codexEndpoint?.() ? { codexEndpoint: true } : {}),
      // On a Codex install whose key Codex refused (a wrong or revoked OPENAI_API_KEY or typed key, or none for a chosen
      // endpoint): true until a turn works or the key changes. A refused ChatGPT login is `codexLogin: 'refused'`.
      ...(codexKey?.() !== undefined && codexLogin?.keyRefused() ? { codexKeyRefused: true } : {}),
      // On a Gemini install: the same for its API key ('settings': GEMINI_API_KEY), or null when there is none, so the web
      // app's login gate holds the work that needs it. Never the key.
      ...(geminiKey?.() !== undefined ? { geminiKey: geminiKey!() } : {}),
      // With the switch of OpenRouter on: where its key comes from while it is started, and the tool test of the chosen model.
      ...(openRouter ? openRouter.health() : {}),
      // The providers that did not take the last call with the key in use now: 'refused', or 'credit' when there is none left. Never the
      // provider's text. A provider that is not in it: the last call was good, or there was none since the start.
      ...(lastCalls ? { lastCall: lastCalls.report() } : {}),
    }),
  )

  // The MCP auth proxy has its own keys, one per CLI process (mcp-proxy.ts); the service's token does not open it.
  const proxy = cfg.mcpProxy
  if (proxy) app.all(`${PROXY_PATH}/:server`, (c) => proxy.handle(c.req.raw, c.req.param('server')))

  app.use('*', async (c, next) => {
    const given = sha(c.req.header('authorization') ?? '')
    if (!timingSafeEqual(given, expected)) throw new HttpError(401, 'unauthorized', 'missing or invalid bearer token')
    await next()
  })

  // ---- the Claude login: the login card of a chat asks here before it sends the message again

  app.post('/login/check', async (c) => {
    if (!login) throw notFound('no such route')
    // `?prove=1`: a person has just signed in, so the login must answer one short message too (scripts/setup --claude-login).
    // `?prove=subscription`: only whether Claude accepts that login, before the key or token that wins over it is turned off.
    const prove = c.req.query('prove')
    if (prove === 'subscription') return c.json({ proof: await login.proveSubscription() })
    return c.json(prove === '1' ? await login.prove() : { login: await login.check() })
  })

  // ---- the Anthropic API key: the web app says that a person changed or removed it, and this service asks for it. The key is
  // not in the request. Where the settings have a Claude login, there is no such route: they win.

  app.post('/anthropic-key/changed', async (c) => {
    if (!anthropicKey) throw notFound('no such route')
    return c.json({ ok: true, taken: await anthropicKey.ask() })
  })

  // ---- the model provider and the keys for it: the web app says that a person changed them, and this service asks again. No key
  // is in the request.

  app.post('/model-choice/changed', async (c) => {
    if (!modelChoice) throw notFound('no such route')
    const [choice, keys, geminiTaken, openRouterTaken] = await Promise.all([
      modelChoice.ask(),
      codexKeys ? codexKeys.ask() : true,
      geminiKeys ? geminiKeys.ask() : true,
      openRouter ? openRouter.askKey() : true,
    ])
    return c.json({ ok: true, taken: choice && keys && geminiTaken && openRouterTaken })
  })

  // ---- the tool test of OpenRouter: the owner tests the chosen model again, or lets a model that did not pass it only read. The state is
  // in GET /health. `taken: false`: the model is not the chosen one, or it has no failed test.

  app.post('/openrouter/model', async (c) => {
    if (!openRouter) throw notFound('no such route')
    const { action, model } = parseOpenRouterModel(await readJson(c.req.raw))
    return c.json({ ok: true, taken: openRouter.choice.ask(action, model) })
  })

  // ---- the ChatGPT sign-in of Codex: "Check again" in the web app, after the person signed in in a terminal. Only the kind comes back.

  app.get('/codex-login', (c) => {
    if (!codexLogin) throw notFound('no such route')
    return c.json({ ok: true, codexLogin: codexLogin.report(), signInCommand: codexLogin.signInCommand })
  })

  app.post('/codex-login/check', async (c) => {
    if (!codexLogin) throw notFound('no such route')
    // What /health says after the look: a refused login stays refused until a sign-in changes it.
    await codexLogin.check()
    return c.json({ ok: true, codexLogin: codexLogin.report(), signInCommand: codexLogin.signInCommand })
  })

  // ---- the device sign-in of Codex: "Log in with ChatGPT" in the web app. This service runs `codex login --device-auth` and gives
  // the link and the one-time code only; the state says when `codex login status` confirms the sign-in. One at a time. Self-hosted
  // only, as the web app's routes.

  const deviceSignIn = () => {
    if (!codexDeviceSignIn || !selfHosted(env)) throw notFound('no such route')
    return codexDeviceSignIn
  }

  app.get('/codex-login/device', (c) => c.json({ ok: true, signIn: deviceSignIn().report() }))

  app.post('/codex-login/device', async (c) => c.json({ ok: true, signIn: await deviceSignIn().start() }))

  app.post('/codex-login/device/cancel', (c) => c.json({ ok: true, signIn: deviceSignIn().cancel() }))

  // ---- the Zernio key: the web app says that a person changed it, and this service asks for it. The key is not in the request.

  app.post('/zernio-key/changed', async (c) => {
    if (!zernioKey) throw notFound('no such route')
    return c.json({ ok: true, taken: await zernioKey.ask() })
  })

  // ---- the person's own MCP servers (custom-mcp.ts). With the feature off there are no such routes.

  app.post('/mcp-servers/changed', async (c) => {
    if (!customServers) throw notFound('no such route')
    return c.json({ ok: true, taken: await customServers.ask() })
  })

  // Tests an address and its headers before the web app stores them: only this service connects to a person's server. The answer has
  // the tools, or a fixed word for what is wrong. Neither the address nor a header is in an answer, an error or the log.
  app.post('/mcp-servers/test', async (c) => {
    if (!cfg.customMcp) throw notFound('no such route')
    const body = await readJson(c.req.raw)
    const { url, headers, ownNetwork } = (body ?? {}) as Record<string, unknown>
    const at = customUrl(url, ownNetwork === true)
    const sent = customHeaders(undefined, headers)
    if (!at || !sent) throw invalid('an address and headers are needed')
    return c.json(await cfg.customMcp.test({ url: at.url, headers: sent, ownNetwork: ownNetwork === true }))
  })

  // ---- the ad accounts of madison.yaml: a person chose one in the web app

  const changeAccounts = async (platform: string, change: (accounts: CompanyAccounts, platform: AdPlatform) => Promise<boolean>) => {
    if (!accounts || !isAdPlatform(platform)) throw notFound('no such route')
    try {
      return { ok: true, agentKnows: await change(accounts, platform) }
    } catch (err) {
      if (err instanceof AccountsError) throw conflict(err.message)
      throw err
    }
  }

  app.put('/company/ad-accounts/:platform', async (c) => {
    const body = await readJson(c.req.raw)
    const saved = await changeAccounts(c.req.param('platform'), (company, platform) => {
      const account = readAdAccount(platform, body)
      if (typeof account === 'string') throw invalid(account)
      return company.save(account)
    })
    return c.json(saved)
  })

  app.delete('/company/ad-accounts/:platform', async (c) => {
    // `undo`: the web app takes back a choice when the route below does not know what was there before, also the only ad account.
    const undo = c.req.query('undo') === '1'
    return c.json(await changeAccounts(c.req.param('platform'), (company, platform) => company.remove(platform, undo)))
  })

  // The web app takes back the choice of this ad account over this connection, which it made just now. `undone` is false when the service does not know what was there before.
  app.delete('/company/ad-accounts/:platform/:customerId', async (c) => {
    const socialAccountId = c.req.query('socialAccountId') ?? ''
    if (!socialAccountId) throw invalid('socialAccountId is missing')
    let undone = false
    const saved = await changeAccounts(c.req.param('platform'), async (company, platform) => {
      const answer = await company.undo(platform, { customerId: c.req.param('customerId'), socialAccountId })
      undone = answer.undone
      return answer.agentKnows
    })
    return c.json({ ...saved, undone })
  })

  // ---- the company's name: a person gave it on the set-up page. Only a self-hosted install: the hosted company folder is never changed here.

  app.put('/company/workspace', async (c) => {
    if (!accounts || !selfHosted(env)) throw notFound('no such route')
    const body = await readJson(c.req.raw)
    const given = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
    const name = readCompanyName(given.name)
    if (typeof name !== 'string') throw invalid(name.error)
    try {
      return c.json({ ok: true, workspace: await accounts.saveWorkspaceName(name) })
    } catch (err) {
      if (err instanceof AccountsError) throw conflict(err.message)
      throw err
    }
  })

  // ---- the company brain as one zip: the Brain page exports it, and imports one after a look at what changes. Only a
  // self-hosted install, like the company's name: the hosted company folder is never changed here.

  const transfer = (): BrainTransfer => {
    if (!brain || !selfHosted(env)) throw notFound('no such route')
    return brain
  }
  /** The zip is the reason: 400. The folder is: 409. */
  const relayTransfer = (err: unknown): unknown =>
    err instanceof TransferError ? (err.state ? conflict(err.message) : invalid(err.message)) : err

  app.get('/company/brain/export', async () => {
    const own = transfer()
    let listed: Awaited<ReturnType<BrainTransfer['exportList']>>
    try {
      listed = await own.exportList()
    } catch (err) {
      throw relayTransfer(err)
    }
    const pieces = own.exportZip(listed.files)
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await pieces.next()
          if (done) controller.close()
          else controller.enqueue(value)
        } catch (err) {
          log(`brain export stopped: ${(err as Error).message}`)
          controller.error(err)
        }
      },
      async cancel() {
        await pieces.return(undefined)
      },
    })
    return new Response(body, {
      headers: {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="${listed.name}"`,
        'cache-control': 'no-store',
      },
    })
  })

  app.post('/company/brain/import', async (c) => {
    const own = transfer()
    const mode = c.req.query('mode')
    // The undo of an import: no zip, the import's commit in its place.
    if (mode === 'undo') {
      const commit = c.req.query('commit') ?? ''
      if (!/^[0-9a-f]{40}$/.test(commit)) throw invalid('commit must be the one of the import')
      try {
        return c.json({ ok: true, result: await own.undoImport(commit) })
      } catch (err) {
        throw relayTransfer(err)
      }
    }
    if (mode !== 'preview' && mode !== 'merge' && mode !== 'replace') throw invalid('mode must be preview, merge, replace or undo')
    const token = c.req.query('token') ?? ''
    if (mode !== 'preview' && !/^[0-9a-f]{64}$/.test(token)) throw invalid('token must be the one of the preview')
    const zip = await readBytes(c.req.raw, ZIP_LIMITS.zipBytes)
    try {
      if (mode === 'preview') return c.json({ ok: true, plan: await own.preview(zip) })
      return c.json({ ok: true, result: await own.apply(zip, mode, token) })
    } catch (err) {
      throw relayTransfer(err)
    }
  })

  // ---- catalog: what the chat's `/` and `@` menus offer

  app.get('/catalog', (c) => c.json(readCatalog(liveFolder(cfg))))

  // ---- staged ad changes: staff see what Madison staged and decide on it; Zernio's status and body pass through

  app.get('/ad-changes', async (c) => {
    const reply = await adChanges.listStaged()
    return c.json(reply.body, reply.status as 200)
  })

  /** The staged changes of one conversation: what its own gateway calls staged and nobody has decided on yet. */
  app.get('/sessions/:id/ad-changes', async (c) => {
    const session = mustGet(c.req.param('id'))
    const events: { type: string; payload: Record<string, unknown> }[] = []
    for (let after = 0; ;) {
      const page = store.eventsAfter(session.id, after, EVENTS_PAGE)
      events.push(...page)
      if (page.length < EVENTS_PAGE) break
      after = page[page.length - 1]!.seq
    }
    const reply = await adChanges.listStaged(stagedChangeIdsOf(events))
    return c.json(reply.body, reply.status as 200)
  })

  app.post('/ad-changes/:changeId', async (c) => {
    const changeId = c.req.param('changeId')
    const body = parseAdChangeDecision(await readJson(c.req.raw))
    if (adBatches.isOnItsWay(changeId)) throw conflict((ON_ITS_WAY.body as { error: string }).error)
    const reply = await adChanges.decide(changeId, body.decision, body.seen)
    log(`ad change ${changeId}: ${body.decision} by ${body.userEmail ?? 'unknown'} -> ${reply.status}`)
    // `confirmed`: the change as it was read right before its confirm, for the web app's record of the decision.
    const answer = typeof reply.body === 'object' && reply.body !== null ? reply.body : { ok: true }
    const { change: confirmed, changeStatus } = reply
    return c.json(
      { ...answer, ...(confirmed ? { confirmed } : {}), ...(changeStatus ? { changeStatus } : {}) },
      (reply.status === 204 ? 200 : reply.status) as 200,
    )
  })

  /** How confirms stand that had not ended when the web app last asked. It keeps each answer that ended. */
  app.post('/ad-change-results', async (c) => {
    const { confirms } = parseAdChangeResults(await readJson(c.req.raw))
    const together = confirms.filter(({ batchId }) => batchId)
    const alone = confirms.filter(({ batchId }) => !batchId)
    const results = [...(await adBatches.results(together)), ...(await adChanges.results(alone))]
    // A batch that this service does not have any more: the change itself says how it stands.
    const known = new Set(results.map(({ changeId }) => changeId))
    results.push(...(await adChanges.results(together.filter(({ changeId }) => !known.has(changeId)))))
    return c.json({ results })
  })

  /**
   * Several changes that a person confirmed with one click. The service compares and keeps them, and sends nothing: the web app writes down who
   * confirmed what, and then starts the batch. From there the service goes on alone.
   */
  app.post('/ad-change-batches', async (c) => {
    const { changes, userEmail } = parseAdChangeBatch(await readJson(c.req.raw))
    const prepared = await adBatches.prepare({ changes, by: userEmail ?? null })
    if (!prepared.oneByOne)
      log(
        `ad changes, batch ${prepared.batchId}: ${prepared.accepted.length} confirmed by ${userEmail ?? 'unknown'}, ${prepared.refused.length} refused`,
      )
    return c.json(prepared)
  })

  /** Takes back what is not sent yet. */
  app.post('/ad-change-batches/stop', async (c) => {
    const { confirms } = parseAdChangeResults(await readJson(c.req.raw))
    return c.json({ stopped: adBatches.stop(confirms) })
  })

  app.post('/ad-change-batches/:id/start', (c) => {
    if (!adBatches.start(c.req.param('id'))) throw notFound('no such batch')
    return c.json({ started: true })
  })

  // ---- brain: the map of the knowledge files, assets, skills and jobs, for the admin's Brain view

  const readBrain = brainReader(cfg.agentCwd, cfg.overlay, log)
  app.get('/brain', (c) => c.json(readBrain()))

  // The map names the file and has just brought the merged folder up to date, so this does not do that again per image.
  app.get('/brain/asset', (c) => {
    const { data, headers } = readAssetFile(cfg.agentCwd, c.req.query('path') ?? '')
    return c.body(data, 200, headers)
  })

  app.get('/brain/text', (c) => c.json(readBrainText(cfg.agentCwd, c.req.query('path') ?? '', readBrain().nodes)))

  /** The message with a note naming the skills, tools and files it picked; the text itself when it picked none or the catalog cannot be read. */
  const forClaude = (text: string): string => {
    if (!/[/@]/.test(text)) return text
    try {
      return withTokenNote(text, readCatalog(liveFolder(cfg)))
    } catch (err) {
      log(`catalog not read for a message: ${(err as Error).message}`)
      return text
    }
  }

  const mustGet = (id: string): Session => {
    const session = isId(id) ? store.getSession(id) : null
    if (!session) throw notFound('session not found')
    return session
  }

  // ---- sessions

  // A title for a new chat from its first message (docs/internals/agent-api.md › POST /titles). No session, no tools.
  // Refused when asked, not at the first callback: what names an app that is not configured would never write back.
  const requireCallbackApp = (name: string | undefined) => {
    if (name !== undefined && !Object.hasOwn(cfg.callbackApps ?? {}, name)) throw invalid(`callback app ${name} is not configured`)
  }

  app.post('/titles', async (c) => {
    const { text, sessionId } = parseTitle(await readJson(c.req.raw))
    if (!text.trim()) throw invalid('text is empty')
    // On the provider of its chat: the message goes to no other company.
    return c.json({ title: await titles(text, sessionId === undefined ? undefined : manager.hostsOf(mustGet(sessionId))) })
  })

  // One rule draft from a person's words (docs/internals/agent-api.md › POST /rules/draft). No session, no tools, nothing saved.
  app.post('/rules/draft', async (c) => {
    const body = parseRuleDraft(await readJson(c.req.raw))
    if (!body.text.trim()) throw invalid('text is empty')
    if (JSON.stringify(body.context).length > RULE_CONTEXT_MAX_CHARS) throw invalid('context is too large')
    return c.json(await ruleDrafts(body))
  })

  /** Refused here, and not in the chat: a provider that this Madison cannot run. */
  const requireProvider = (provider: Provider) => {
    if (!(chatRuntimes?.canRun(provider) ?? provider === 'claude'))
      throw conflict(`${providerName(provider)} does not run in this Madison.`)
  }
  /** Starts the runtime of a chat now, so that its next message does not wait for it. A failure is told at that message. */
  const startAhead = (provider: Provider) => void chatRuntimes?.ensure(provider).catch(() => {})

  /**
   * The runtime of this chat runs before its message is taken: after a restart only the one of new work does. One that cannot start is told in
   * the chat (agent.ts), as before.
   */
  const startRuntime = async (session: Session) => {
    if (!chatRuntimes) return
    const provider = manager.runtimeOf(session)
    if (provider === 'claude' || !chatRuntimes.canRun(provider)) return
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), runtimeWaitMs)))
    const started = chatRuntimes
      .ensure(provider)
      .catch((err: Error) => log(`session ${session.id}: ${provider} did not start: ${err.message.split('\n')[0]}`))
    const end = await Promise.race([started, late])
    clearTimeout(timer)
    if (end === 'late') throw new HttpError(503, 'starting', `${providerName(provider)} is starting. Send your message again in a minute.`)
  }

  app.post('/sessions', async (c) => {
    const body = parseCreateSession(await readJson(c.req.raw))
    if (store.getSession(body.id)) throw conflict('session id already exists')
    requireCallbackApp(body.app)
    if (body.provider) requireProvider(body.provider)
    const session = store.createSession({
      id: body.id,
      userEmail: body.userEmail,
      permissionMode: body.permissionMode ?? 'default',
      provider: body.provider ?? null,
      model: body.model ?? null,
      callbackApp: body.app ?? null,
    })
    if (body.provider) {
      store.append(session.id, 'model.changed', { provider: body.provider, model: session.model })
      startAhead(body.provider)
    }
    return c.json({ session: store.getSession(session.id) }, 201)
  })

  app.get('/sessions/:id', (c) => {
    const session = mustGet(c.req.param('id'))
    return c.json({ session, openRequests: store.openRequests(session.id), runtime: manager.runtimeOf(session) })
  })

  app.post('/sessions/:id/messages', async (c) => {
    const id = mustGet(c.req.param('id')).id
    const body = parseMessage(await readJson(c.req.raw))
    const text = body.text ?? ''
    const images = body.images ?? []
    const files = body.files ?? []
    if (!text.trim() && images.length === 0 && files.length === 0) throw invalid('message needs text or at least one file')

    const check = () => {
      const seq = store.getMessageSeq(id, body.messageId)
      if (seq !== null) return seq
      const session = mustGet(id)
      if (session.status === 'closed') throw conflict(CHAT_CLOSED)
      if (body.fromApp && store.startedByPerson(id)) throw conflict(APP_CHATS_ONLY)
      if (session.status !== 'idle') throw conflict('Madison is still answering. Send your message again when the answer has ended.')
      return null
    }
    const before = check()
    if (before !== null) return c.json({ seq: before }, 202)
    await startRuntime(mustGet(id))
    // It can have waited: another message, or this one sent again, may have come in meanwhile.
    const meanwhile = check()
    if (meanwhile !== null) return c.json({ seq: meanwhile }, 202)

    const decoded = images.map((image) => decodeImage(image.data))
    // The chat shows them. The agent does not get them.
    const stills = (body.stills ?? []).map((image) => decodeImage(image.data))

    // Self-hosted: the images stay on this computer, in a folder of this chat, so that the chat shows them again after a reload
    // and deleting the chat for good deletes them. They are written first: a message that cannot keep its images is not accepted.
    const kept = manager.images
    if (kept && decoded.length + stills.length > 0)
      kept.save(
        id,
        body.messageId,
        [...decoded, ...stills].map((i) => ({ data: Buffer.from(i.data, 'base64') })),
      )
    let event: ReturnType<typeof store.append>
    try {
      event = store.append(id, 'user.message', {
        messageId: body.messageId,
        text,
        images: decoded.map((i) => ({ mediaType: i.mediaType, bytes: i.bytes, ...(kept ? { stored: true } : {}) })),
        // A service that keeps no images has none to show for a file.
        ...(files.length > 0 ? { files: kept ? files : files.map((file) => ({ ...file, image: null })) } : {}),
        ...(body.note ? { note: body.note } : {}),
        ...(body.fromApp ? { fromApp: body.fromApp } : {}),
        userEmail: body.userEmail,
      })
    } catch (err) {
      kept?.discardMessage(id, body.messageId)
      throw err
    }
    // Where this message continues the conversation, so a later edit can go back to just before it.
    store.recordMessage(id, body.messageId, event.seq, store.getChainPoint(id))
    store.forgetChainPoint(id)

    // The event above keeps the text as typed; the agent also gets what its `/` and `@` tokens stand for. Those of an app stand for nothing.
    const said = body.fromApp ? appMessageText(body.fromApp, text) : text.trim() ? forClaude(text) : ''
    manager.submit(id, {
      text: [body.note, body.filesNote, said].filter(Boolean).join('\n\n'),
      images: decoded.map((img) => ({ mediaType: img.mediaType, data: img.data })),
    })
    return c.json({ seq: event.seq }, 202)
  })

  // One image of a message, for the web app's signed-in route. Only where the images are kept (self-hosted).
  app.get('/sessions/:id/images/:messageId/:index', (c) => {
    const id = mustGet(c.req.param('id')).id
    const raw = c.req.param('index')
    if (!manager.images || !/^1?[0-9]$/.test(raw)) throw notFound('image not found')
    const { data, mediaType } = manager.images.read(id, c.req.param('messageId'), Number(raw))
    return c.body(data, 200, { ...IMAGE_HEADERS, 'Content-Type': mediaType })
  })

  app.get('/sessions/:id/events', (c) => {
    const id = mustGet(c.req.param('id')).id
    const afterRaw = c.req.query('after') ?? c.req.header('last-event-id') ?? '0'
    const after = Number(afterRaw)
    if (!Number.isInteger(after) || after < 0) throw invalid('after must be a non-negative integer')

    return streamSSE(c, async (stream) => {
      const pending: AgentEvent[] = []
      let wake: (() => void) | null = null
      let closed = false
      // Subscribe before replaying so nothing falls between the replay and the live tail.
      const unsubscribe = store.subscribe(id, (event) => {
        if (closed) return
        // A reader that does not keep up: the stream ends, and the page reads on from its last event.
        if (pending.length >= STREAM_WAITING_MAX) {
          closed = true
          pending.length = 0
        } else pending.push(event)
        wake?.()
      })
      const ping = setInterval(() => {
        stream.write(': ping\n\n').catch(() => {})
      }, 15_000)
      stream.onAbort(() => {
        closed = true
        wake?.()
      })
      const send = (event: AgentEvent) =>
        stream.writeSSE({
          ...(event.seq !== null ? { id: String(event.seq) } : {}),
          event: event.type,
          data: JSON.stringify(event),
        })
      try {
        let last = after
        for (;;) {
          const rows = store.eventsAfter(id, last, 500)
          if (rows.length === 0) break
          for (const row of rows) {
            if (closed) return
            await send(row)
            last = row.seq
          }
        }
        while (!closed) {
          while (pending.length > 0 && !closed) {
            const event = pending.shift()!
            if (event.seq !== null) {
              if (event.seq <= last) continue
              last = event.seq
            }
            await send(event)
          }
          if (closed) break
          await new Promise<void>((resolve) => (wake = resolve))
          wake = null
        }
      } finally {
        clearInterval(ping)
        unsubscribe()
      }
    })
  })

  app.post('/sessions/:id/requests/:requestId', async (c) => {
    const id = mustGet(c.req.param('id')).id
    const requestId = c.req.param('requestId')
    const reply = parseReply(await readJson(c.req.raw))
    const row = store.getRequest(id, requestId)
    if (!row) throw notFound('request not found')
    if (!row.open) throw conflict('Someone already answered this, or it was closed.')
    if (row.request.kind !== reply.kind) throw invalid(`request is of kind "${row.request.kind}"`)
    if (reply.kind === 'question' && row.request.kind === 'question') {
      const known = new Set(row.request.questions.map((q) => q.question))
      const unknown = Object.keys(reply.answers).find((q) => !known.has(q))
      if (unknown !== undefined) throw invalid('answers has a key that is not one of the questions')
    }
    if (!manager.reply(requestId, reply)) throw conflict('Someone already answered this, or it was closed.')
    return c.json({ ok: true })
  })

  app.post('/sessions/:id/rewind', async (c) => {
    const id = mustGet(c.req.param('id')).id
    const body = parseRewind(await readJson(c.req.raw))
    const event = manager.rewind(id, body.messageId)
    return c.json({ seq: event.seq })
  })

  app.post('/sessions/:id/mode', async (c) => {
    const session = mustGet(c.req.param('id'))
    const body = parseMode(await readJson(c.req.raw))
    if (session.status === 'closed') throw conflict(CHAT_CLOSED)
    await manager.setMode(session.id, body.permissionMode)
    return c.json({ session: store.getSession(session.id) })
  })

  app.post('/sessions/:id/model', async (c) => {
    const body = parseChatModel(await readJson(c.req.raw))
    const session = mustGet(c.req.param('id'))
    if (session.status === 'closed') throw conflict(CHAT_CLOSED)
    requireProvider(body.provider)
    manager.setModel(session, body.provider, body.model)
    startAhead(body.provider)
    return c.json({ session: store.getSession(session.id) })
  })

  app.post('/sessions/:id/staged', async (c) => {
    const session = mustGet(c.req.param('id'))
    const body = parseStagedDecision(await readJson(c.req.raw))
    if (session.status === 'closed') throw conflict(CHAT_CLOSED)
    await manager.decideStaged(session.id, body.decision, body.userEmail ?? null, body.seen)
    return c.json({ ok: true })
  })

  app.post('/sessions/:id/interrupt', async (c) => {
    const session = mustGet(c.req.param('id'))
    await manager.interrupt(session.id)
    return c.json({ ok: true })
  })

  // A deleted chat keeps its log and worktree, so it can be restored; `?purge=true` removes it for good, and with
  // `&ifClosed=true` only while it is still deleted.
  app.delete('/sessions/:id', async (c) => {
    const session = mustGet(c.req.param('id'))
    if (c.req.query('purge') === 'true') await manager.purgeSession(session.id, { ifClosed: c.req.query('ifClosed') === 'true' })
    else manager.closeSession(session.id)
    return c.json({ ok: true })
  })

  app.post('/sessions/:id/reopen', (c) => {
    const session = mustGet(c.req.param('id'))
    manager.reopenSession(session.id)
    return c.json({ session: store.getSession(session.id) })
  })

  // ---- jobs

  app.post('/jobs', async (c) => {
    const body = parseCreateJob(await readJson(c.req.raw))
    const existing = store.getJob(body.id)
    if (existing) return c.json({ job: existing }, 202)
    requireCallbackApp(body.app)
    const job = store.insertJob({ id: body.id, kind: body.kind, params: body.params, callbackApp: body.app ?? null })
    jobs.enqueue(job.id)
    return c.json({ job }, 202)
  })

  app.get('/jobs/:id', (c) => {
    const id = c.req.param('id')
    const job = isId(id) ? store.getJob(id) : null
    if (!job) throw notFound('job not found')
    return c.json({ job })
  })

  return app
}
