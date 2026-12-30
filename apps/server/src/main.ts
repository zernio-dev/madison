import { chmodSync, mkdirSync, readFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { assertConfig } from '@madison/config'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { ConnectorError, probeCodexConnectors, probeConnectors, probeGeminiConnectors, SessionManager } from './agent.ts'
import {
  agentCheckPaths,
  checkAgentUser,
  checkShellUser,
  clearRunDir,
  guardHome,
  jobsDirOf,
  killAgentProcesses,
  makeJobsDir,
  removeOldJobFolders,
  shellCheckPaths,
  sudoWorks,
} from './agent-user.ts'
import { adChangeSender, createApp, currentAdChanges } from './app.ts'
import { CallbackSender } from './callback.ts'
import { anthropicKeyInUse } from './anthropic-key.ts'
import { LastCalls } from './last-calls.ts'
import { accessDigest } from './runtime/codex-keys.ts'
import { ClaudeDefault } from './claude-default.ts'
import { CodexDeviceSignIn, CodexLoginWatch, codexHome, codexLoginStatus, loginFileStamp, signInCommand } from './codex-login.ts'
import { ChatImages } from './chat-images.ts'
import { configureCodebase } from './codebase.ts'
import { brainTransfer } from './brain-transfer.ts'
import { companyAccounts } from './company-accounts.ts'
import { type Config, envFilePath, loadEnvFile, readConfig, zernioKeyNote } from './config.ts'
import { customMcpFor, storedCustomServers } from './custom-mcp-setup.ts'
import { selfHosted } from './features.ts'
import { childEnv } from './guard.ts'
import { JobRunner } from './jobs.ts'
import { endOnUncaughtError, log, takeConsole, wholeError } from './log-line.ts'
import { createLoginWatch, readClaudeCode, readSetup } from './login.ts'
import { PROXY_PATH } from './mcp-proxy.ts'
import { chatCanRunOn, ModelChoiceWatch, type Provider, RUNTIME_PROVIDERS, WITH_OPENROUTER } from './model-choice.ts'
import { OPENROUTER_HOST, openRouterHost, openRouterOn } from './features.ts'
import { OPENROUTER_DEFAULT_MODEL } from './runtime/openrouter.ts'
import { openRouterSetup, type OpenRouterSetup } from './runtime/openrouter-setup.ts'
import { askAppsToPurge } from './purge.ts'
import { codexBinOf, providerOf } from './runtime/codex-env.ts'
import { GEMINI_DEFAULT_MODEL } from './runtime/gemini-base.ts'
import { RuntimeSwitch } from './runtime/switch.ts'
import { storedAnthropicKey, storedZernioKey } from './zernio-key.ts'
import { Store } from './store.ts'
import { ruleDraftWriter } from './rule-draft.ts'
import { titleWriter } from './titles.ts'

takeConsole()
endOnUncaughtError()
loadEnvFile()
let cfg: Config
try {
  // After the env file, which sets variables too. The settings of the hosted service pass: only the token is required.
  assertConfig('server')
  cfg = readConfig()
} catch (err) {
  // A bad setting (AGENT_USER root or this user, say): nothing has run yet.
  log(`FATAL ${(err as Error).message}`)
  process.exit(1)
}
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version as string

mkdirSync(cfg.dataDir, { recursive: true, mode: 0o700 })
if (cfg.overlay) {
  // Before the agent user's check below, which reads the merged folder.
  cfg.overlay.refresh()
  log(`agent folder: defaults/ with ${cfg.overlay.companyDir} on top, merged in ${cfg.overlay.liveDir}`)
}
const store = new Store(join(cfg.dataDir, 'agentd.db'))
cfg.customMcp = customMcpFor(cfg, store, log)

const keyNote = zernioKeyNote(process.env)
if (keyNote) log(keyNote)
for (const [name, missing] of Object.entries(cfg.mcp.skipped))
  log(`MCP server ${name} disabled: ${missing.join(', ').replace('MCP_ZERNIO_API_KEY', 'ZERNIO_API_KEY')} not set`)

// With AGENT_USER the CLI runs as that user (agent-user.ts). Before any CLI starts, the setup is checked as that user:
// the service's keys must be closed to it, its workspaces its own. A setup that is not done (or not complete) stops the service
// here, with the reason; removing AGENT_USER from the env file goes back to the service's own user.
if (cfg.agentUser) {
  const agent = cfg.agentUser
  clearRunDir(agent)
  // Nothing changes on disk until sudo works: a setup not yet started stops here.
  const sudo = await sudoWorks(agent)
  const problems: string[] = sudo ? [sudo] : []
  if (!sudo) {
    // What a restart left running as the agent: this service's user cannot signal it, so systemd's stop did not end it.
    await killAgentProcesses(agent).catch((err: Error) =>
      problems.push(`could not end the agent's old processes: ${err.message.split('\n')[0]}`),
    )
    problems.push(...guardHome(cfg, agent, log).map((path) => `"other" access left on ${path}`))
    // With a shell user, the jobs' workspaces are in a folder of their own that it cannot enter. The check below judges it.
    const jobs = jobsDirOf(cfg)
    if (jobs)
      await makeJobsDir(agent, jobs).catch((err: Error) =>
        problems.push(`could not make the jobs' folder ${jobs}: ${err.message.split('\n')[0]}`),
      )
    problems.push(...(await checkAgentUser(agent, agentCheckPaths({ ...cfg, agentUser: agent }, envFilePath()), childEnv())))
    problems.push(...(await checkShellUser(agent, shellCheckPaths({ ...cfg, agentUser: agent }, envFilePath()))))
  }
  if (problems.length > 0) {
    log(`FATAL agent user check failed for ${agent.user} (docs/user/agent-user.md): ${problems.join('; ')}`)
    process.exit(1)
  }
  // Jobs that ran when the service stopped before the jobs' folder came left their workspaces next to the chats.
  if (jobsDirOf(cfg))
    await removeOldJobFolders(agent, cfg.worktreesDir).then(
      (names) => names.length > 0 && log(`agent user: removed old job workspaces from ${cfg.worktreesDir}: ${names.join(', ')}`),
      (err: Error) => log(`agent user: old job workspaces not removed: ${err.message.split('\n')[0]}`),
    )
  log(
    `agent user: ${agent.user}, checks passed (the claude CLI runs as ${agent.user}${agent.shellUser ? `, its shell commands as ${agent.shellUser}` : ''})`,
  )
} else {
  log(`agent user: off (AGENT_USER unset), the claude CLI runs as ${userInfo().username}`)
}
// With a login of AGENT_USER's own, the check above stopped a setup with no login. Else the service stays up with no
// login: the web app then shows how to sign in, and jobs on Claude wait (login.ts). On Codex or Gemini the web app holds work on
// that runtime's own sign-in or key instead.
// The last call with each API key. A login of a subscription is no key: it has a state of its own.
const lastCalls = new LastCalls((provider) => {
  if (provider === 'claude') return anthropicKeyInUse()
  if (provider === 'gemini') return runtimes.gemini?.host.opts.apiKey() ?? null
  if (provider === 'openrouter') return runtimes.openrouter?.apiKey() ?? null
  const access = runtimes.codex?.access()
  return access?.apiKey ? accessDigest(access) : null
}, log)
// The watches of the logins hold a refusal of their own, which the page shows too: a title or a rule draft that works ends it.
lastCalls.onWorked = (provider) => {
  if (provider === 'claude') login.worked()
  if (provider === 'codex') codexLogin.worked(codexLogin.accessId())
}
const login = createLoginWatch(cfg, log, lastCalls)
// The name of Claude Code's own default model (claude-default.ts). A person who logs in sees it before the first chat: asked again then.
const claudeDefault = new ClaudeDefault(() => login.report())
login.onWorking(() => {
  probeConnectors(cfg, log, (model) => claudeDefault.learned(model)).catch((err: Error) =>
    log(`claude code: its default model is not known: ${err.message.split('\n')[0]}`),
  )
})
// The Anthropic API key that a person typed in the web app (anthropic-key.ts), asked for before the first look at the login. A new
// one, or none, ends the Claude Code processes that run, so the next turn starts with it, and the login is looked at again.
let sessions: SessionManager | null = null
const anthropicKey = storedAnthropicKey(cfg, log, () => {
  sessions?.renewProcesses()
  login.recheck().catch((err: Error) => log(`claude login: the check failed: ${err.message.split('\n')[0]}`))
})
await anthropicKey?.start(3_000)
// The runtime of new chats, jobs, titles and rule drafts: MADISON_PROVIDER, else the provider chosen in the web app's page
// (runtime/switch.ts). Codex and Gemini start the first time they are chosen, with no restart; running chats keep theirs.
try {
  providerOf(process.env)
} catch (err) {
  log(`FATAL ${(err as Error).message}`)
  process.exit(1)
}
// Blocker check of a runtime before it takes work: only the configured MCP servers, never the login's personal claude.ai
// connectors. A configured server that fails to connect is logged, not fatal. Codex and Gemini are checked the first time they
// run new work (runtime/switch.ts), so a choice of the page that cannot run leaves new work on the provider that ran before.
async function runtimeCheck(provider: Provider): Promise<void> {
  const servers =
    provider === 'codex' && runtimes.codex
      ? await probeCodexConnectors(cfg, runtimes.codex.server)
      : provider === 'gemini' && runtimes.gemini
        ? await probeGeminiConnectors(cfg, runtimes.gemini.host)
        : provider === 'openrouter' && runtimes.openrouter
          ? await probeCodexConnectors(cfg, runtimes.openrouter.server)
          : await probeConnectors(cfg, log, (model) => claudeDefault.learned(model))
  log(`connector check passed (${provider}): MCP servers ${servers.map((s) => `${s.name}=${s.status}`).join(', ') || 'none'}`)
}
function startupFailed(err: unknown, provider: Provider): never {
  const message = (err as Error).message
  if (err instanceof ConnectorError) log(`FATAL connector check failed: ${message}`)
  // Not made with no MCP proxy: the error says what is missing.
  else if (provider !== 'claude' && !cfg.mcpProxy) log(`FATAL ${message}`)
  else if (provider === 'codex' || provider === 'openrouter')
    log(`FATAL could not start Codex (${codexBinOf(process.env)} app-server): ${message}`)
  else if (provider === 'gemini')
    log(`FATAL could not start the Gemini CLI (${process.env.GEMINI_BIN?.trim() || 'gemini'} --acp): ${message}`)
  else log(`FATAL could not start the claude CLI at ${cfg.agentUser?.claudeExecutable ?? cfg.claudeExecutable}: ${message}`)
  process.exit(1)
}
let switchReady = false
let retryWaitingJobs = () => {}
// OpenRouter: Codex once more, for models of other companies, behind MADISON_OPENROUTER (runtime/openrouter-setup.ts). A choice of it waits
// for the tool test of its model.
const openRouter: OpenRouterSetup | null = openRouterOn(process.env)
  ? openRouterSetup({
      env: process.env,
      cfg,
      log,
      version,
      target: cfg.callbackApps.madison ?? null,
      runtimes: () => runtimes,
      modelChoice: () => modelChoice,
    })
  : null
const runtimes = new RuntimeSwitch({
  env: process.env,
  cfg,
  log,
  version,
  target: cfg.callbackApps.madison ?? null,
  codexModel: () => process.env.CODEX_MODEL?.trim() || modelChoice.appModel('codex'),
  check: (provider) => runtimeCheck(provider),
  endpoint: () => modelChoice.endpointUrl(),
  onCodexKey: () => void codexLogin.check(),
  // Jobs that wait for a Claude login run on Codex or Gemini (jobs.ts).
  geminiModel: () => modelChoice.appModel('gemini'),
  ...(openRouter ? { openRouter: openRouter.runtime, openRouterModel: () => openRouter.choice.model() } : {}),
  onRuntime: (provider) => {
    if (provider !== 'claude') retryWaitingJobs()
  },
})
// The model provider and model chosen in the web app (model-choice.ts). A new Claude model ends the processes that run, so the
// next turn starts with it. Codex and Gemini run from the page's choice with the MCP proxy only (they need it for every call).
const modelChoice = new ModelChoiceWatch({
  target: cfg.callbackApps.madison ?? null,
  cfg,
  log,
  available: cfg.mcpProxy ? (openRouter ? WITH_OPENROUTER : RUNTIME_PROVIDERS) : undefined,
  onChange: () => {
    sessions?.renewProcesses()
    runtimes.modelChanged()
    if (switchReady) void openRouter?.choice.follow()
  },
  onFirst: (choice) => {
    const endpoint = process.env.OPENAI_BASE_URL?.trim() || choice?.endpointUrl || null
    if (openRouter) store.settleOldEndpoint(endpoint === null ? OPENROUTER_HOST : openRouterHost(endpoint))
  },
  // /health reports the runtime of new work, never one whose check has not passed.
  runningNow: () => runtimes.running,
  onProvider: (provider, retry) => {
    if (!switchReady) return
    if (provider === 'openrouter' && openRouter) return void openRouter.choice.follow()
    // A try again waits for nothing: a start or a check that runs decides first.
    if (retry && runtimes.busy) return
    if (retry) modelChoice.retrying()
    runtimes.use(provider).catch((err: Error) => {
      log(`provider: ${provider} did not start: ${err.message.split('\n')[0]}`)
      // A later choice that waits decides what runs, and what /health says.
      if (!runtimes.busy) modelChoice.failed()
    })
  },
})
await modelChoice.start(3_000)
// The ChatGPT sign-in of Codex, which the person makes in a terminal: only `codex login status`, never its login file (codex-login.ts).
// Codex runs as this service's user, also with AGENT_USER, and keeps its sign-in in Madison's folder (<data folder>/codex, 0700).
const codexFolder = codexHome(cfg.dataDir)
// Codex wants its CODEX_HOME to exist, also for `codex login` before the first Codex chat; only this service's user may open it.
try {
  mkdirSync(codexFolder, { recursive: true, mode: 0o700 })
  chmodSync(codexFolder, 0o700)
} catch (err) {
  // A folder of another user (a `codex login` run as root, for example): Claude does not need it, Codex does.
  log(`codex folder: cannot make it private to this service: ${(err as Error).message.split('\n')[0]}`)
  if (process.env.MADISON_PROVIDER?.trim() === 'codex') {
    log('FATAL MADISON_PROVIDER=codex needs <data folder>/codex, owned by this service user')
    process.exit(1)
  }
}
const codexBin = codexBinOf(process.env)
const codexLogin = new CodexLoginWatch(
  // Codex's own folder as the working folder, as the Codex runtime: not the company checkout, which the agent can change.
  () => codexLoginStatus(codexBin, codexFolder, process.env, undefined, codexFolder),
  signInCommand(readSetup(), codexFolder, codexBin),
  {
    // The access the Codex runtime uses now: a refusal is of that one (runtime/codex-keys.ts codexAccess).
    access: () => {
      const access = runtimes.codex?.access()
      return { kind: access?.login.kind === 'apiKey' ? 'key' : 'login', id: access ? accessDigest(access) : 'none' }
    },
    stamp: () => loginFileStamp(codexFolder),
    onLoginFile: () => {
      log('codex: the login file changed; Codex chats go on with a new app-server at their next message')
      sessions?.renewProcesses('codex')
    },
  },
)
void codexLogin.check()
// "Log in with ChatGPT" of the page: this service runs Codex's device flow itself, as the user and with the folder above.
const codexDeviceSignIn = new CodexDeviceSignIn({
  executable: codexBin,
  cwd: codexFolder,
  env: process.env,
  home: codexFolder,
  watch: codexLogin,
  log,
})
const { state: loginState, kind: loginKind } = await login.check()
if (loginState === 'ok') log(`claude login: ${loginKind ?? 'unknown kind'}`)
else if (loginState === 'unknown') log('claude login: could not check it')
const claudeCode = await readClaudeCode(cfg)
log(`claude code: ${claudeCode.version ?? 'no version (it does not run)'}`)
// The MCP auth proxy (mcp-proxy.ts): the CLI gets a key of its own in place of each HTTP server's token.
if (cfg.mcpProxy) {
  cfg.mcpProxy.setLog(log)
  log(`mcp proxy: on, the CLI reaches the HTTP MCP servers through 127.0.0.1:${cfg.port}/mcp-proxy without their tokens`)
} else
  log(
    `mcp proxy: off (AGENT_MCP_PROXY unset), the CLI gets the MCP servers' tokens${cfg.agentUser ? `, which ${cfg.agentUser.user} can read` : ''}`,
  )

// The listener. With the MCP auth proxy on it starts here, before the startup probe, whose CLI reaches its HTTP servers
// through it; until the service is ready, every other route answers 503. With the proxy off it starts once the
// service is ready, as before.
const early = new Hono()
const proxy = cfg.mcpProxy
if (proxy) early.all(`${PROXY_PATH}/:server`, (c) => proxy.handle(c.req.raw, c.req.param('server')))
early.all('*', (c) => c.json({ error: { code: 'busy', message: 'madison-agentd is starting' } }, 503))
let fetchApp: (req: Request) => Response | Promise<Response> = (req) => early.fetch(req)
const listen = () =>
  serve({ fetch: (req) => fetchApp(req), port: cfg.port, hostname: cfg.host }, (info) => {
    log(
      `madison-agentd ${version} listening on ${cfg.host}:${info.port} (cwd ${cfg.agentCwd}, callback ${
        cfg.callbackUrl ? `on${cfg.defaultCallbackApp ? ` (default app ${cfg.defaultCallbackApp})` : ''}` : 'off'
      }, chat callback apps: ${Object.keys(cfg.callbackApps).join(', ') || 'none'}, max live ${cfg.maxLiveSessions})`,
    )
  })
let server = proxy ? listen() : null

// The proxy gets its host (the chats) before the first check of Codex or Gemini, whose app-server or CLI reaches the MCP servers
// through it.
const manager = new SessionManager(store, cfg, log, undefined, login)
// A chat or a job that Codex refused marks the access in use as refused, so /health and the page's gate say so (rule drafts
// do too); one that worked clears it.
manager.codexRefused = (access) => codexLogin.refused(access)
manager.codexWorked = (access) => codexLogin.worked(access)
manager.codexAccessId = () => codexLogin.accessId()
manager.codexAccessKind = () => codexLogin.accessKind()
manager.lastCalls = lastCalls
manager.settingsModel = (provider) => modelChoice.report().modelsInSettings[provider] ?? null
manager.onClaudeDefault = (model) => claudeDefault.learned(model)
runtimes.attach(manager)

// The provider that runs at start: its runtime starts now and is checked (runtimeCheck). One that MADISON_PROVIDER names and that
// fails stops the service; one of the page's leaves new work on Claude at start (and on the provider before, for a choice made
// later), and the log says why.
await openRouter?.ready
switchReady = true
const first = modelChoice.wanted()
try {
  if (first === 'openrouter' && openRouter) await openRouter.choice.atStart()
  else await runtimes.use(first)
} catch (err) {
  if (modelChoice.report().chosenFrom === 'settings') startupFailed(err, first)
  log(`provider: ${first} did not start, Claude runs: ${(err as Error).message.split('\n')[0]}`)
  if (!runtimes.busy) modelChoice.failed()
}
if (runtimes.running === 'claude') {
  try {
    await runtimeCheck('claude')
  } catch (err) {
    startupFailed(err, 'claude')
  }
}
// The tool test takes its time: the service does not wait for it.
void openRouter?.choice.follow()
if (runtimes.running === 'openrouter')
  log(
    `provider: openrouter, model ${openRouter!.choice.model()} (new chats run on OpenRouter; chats that started on another runtime stay on it)`,
  )
if (runtimes.running === 'codex') log('provider: codex (new chats run on Codex; chats that started on another runtime stay on it)')
if (runtimes.running === 'gemini')
  log(`provider: gemini, model ${runtimes.gemini!.host.model} (new chats run on Gemini; chats that started on another runtime stay on it)`)

sessions = manager
const callback = new CallbackSender(store, { baseUrl: cfg.callbackUrl, token: cfg.callbackToken, apps: cfg.callbackApps, log })
const jobs = new JobRunner(store, manager, callback, cfg, log, fetch, login)
retryWaitingJobs = () => jobs.retryWaiting()

// Before the first job and the first message, where the web app already runs; else it is asked again until it answers.
const zernioKey = storedZernioKey(cfg, log, () => manager.renewProcesses())
await zernioKey?.start(3_000)
const customServers = cfg.customMcp ? storedCustomServers(cfg, cfg.customMcp, log, () => manager.renewProcesses()) : null
await customServers?.start(3_000)

callback.start()
manager.recover()
if (selfHosted()) {
  // Chats' images stay on this computer, in a folder of this service's data. A folder of a chat that no longer exists goes now.
  const images = new ChatImages(join(cfg.dataDir, 'chat-images'))
  manager.images = images
  try {
    const { folders, kept } = images.sweep((id) => store.getSession(id) !== null)
    log(`chat images: kept for ${kept} chats, removed ${folders} leftover folders`)
  } catch (err) {
    log(`chat images: leftovers not removed: ${(err as Error).message.split('\n')[0]}`)
  }
}
manager.startPurge(() => askAppsToPurge({ apps: cfg.callbackApps, log }))
jobs.recover()

const mirror = configureCodebase(cfg, log)
if (mirror) mirror.ensure().catch(() => {})
else log('codebase: mirror off, no repository in CODE_REPO_URL')

const adChanges = currentAdChanges(cfg)
// It goes on with the ad changes that were confirmed before this start.
const adBatches = adChangeSender({ store, adChanges, log })
void adBatches.run()

const app = createApp({
  store,
  manager,
  jobs,
  cfg,
  adChanges,
  adBatches,
  version,
  log,
  // On the runtime of new work at each call (agent.ts): Codex, Gemini, else Claude with its login.
  titles: titleWriter(
    cfg,
    log,
    undefined,
    () => manager.codexServer,
    () => manager.geminiHost,
    lastCalls,
  ),
  ruleDrafts: ruleDraftWriter(
    cfg,
    log,
    login,
    undefined,
    () => manager.codexServer,
    codexLogin,
    () => manager.geminiHost,
    lastCalls,
  ),
  login,
  claudeCode,
  accounts: companyAccounts(cfg.overlay, log, (fn) => manager.workspaces.exclusive(fn)),
  brain: brainTransfer(cfg.overlay, log, (fn) => manager.workspaces.exclusive(fn)),
  zernioKey,
  customServers,
  anthropicKey,
  modelChoice,
  chatRuntimes: {
    canRun: (provider) => chatCanRunOn(provider, modelChoice.report()),
    ensure: (provider) => runtimes.ensure(provider),
  },
  // Madison names the default of Gemini itself. Codex does not say its own before a chat runs.
  defaultModels: () => ({
    claude: claudeDefault.model,
    gemini: GEMINI_DEFAULT_MODEL,
    ...(openRouter ? { openrouter: OPENROUTER_DEFAULT_MODEL } : {}),
  }),
  codexLogin,
  // Where the keys of Codex and Gemini come from while each is started (chats may run on it); no field before.
  codexKey: () => (runtimes.codex && runtimes.isUp('codex') ? runtimes.codex.access().source : undefined),
  codexEndpoint: () => {
    if (!runtimes.codex || !runtimes.isUp('codex')) return undefined
    const { login } = runtimes.codex.access()
    return login.kind === 'apiKey' && Boolean(login.baseUrl)
  },
  codexKeys: { ask: () => runtimes.askKeys() },
  geminiKey: () => (runtimes.gemini && runtimes.isUp('gemini') ? runtimes.gemini.source() : undefined),
  geminiKeys: { ask: () => runtimes.askGeminiKey() },
  openRouter,
  lastCalls,
  codexDeviceSignIn,
})
fetchApp = (req) => app.fetch(req)
server ??= listen()

let stopping = false
function shutdown(signal: string): void {
  if (stopping) return
  stopping = true
  log(`${signal}: shutting down`)
  callback.stop()
  login.stop()
  zernioKey?.stop()
  customServers?.stop()
  anthropicKey?.stop()
  modelChoice.stop()
  codexDeviceSignIn.close()
  manager.shutdown()
  runtimes.stop()
  server?.close()
  // A learn commit in flight gets a moment to finish.
  const exit = () => process.exit(0)
  manager.workspaces.drain().then(exit, exit)
  setTimeout(exit, 20_000).unref()
}
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('unhandledRejection', (err) => log(`unhandled rejection: ${wholeError(err)}`))
