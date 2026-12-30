// The person's own MCP servers at the start of the service: whether they are on (MADISON_CUSTOM_MCP=true, self-hosted, with the MCP
// proxy), and where they come from: the web app, over the callback route, as the keys that a person types there (zernio-key.ts).

import { type CustomServer, readCustomServers } from '@madison/chat-tools'
import { isUnattendedTurn } from './agent-actions.ts'
import { isAppChat } from './app-chats.ts'
import type { Config } from './config.ts'
import { CustomMcp, secretsOf } from './custom-mcp.ts'
import { selfHosted } from './features.ts'
import type { Store } from './store.ts'
import { StoredSecret } from './zernio-key.ts'

type Log = (msg: string) => void

/** Null when the feature is off. Without the MCP proxy it stays off: there, nothing would check a call. */
export function customMcpFor(
  cfg: Pick<Config, 'mcpProxy' | 'callbackApps' | 'port'>,
  store: Store,
  log: Log,
  env: NodeJS.ProcessEnv = process.env,
): CustomMcp | null {
  if (env.MADISON_CUSTOM_MCP !== 'true' || !selfHosted(env)) return null
  const app = cfg.callbackApps.madison
  if (!cfg.mcpProxy || !app) {
    log('own MCP servers: off. MADISON_CUSTOM_MCP=true needs AGENT_MCP_PROXY=on and MADISON_APP_CALLBACK_URL')
    return null
  }
  const custom = new CustomMcp({
    log,
    appUrl: app.baseUrl,
    port: cfg.port,
    isUnattended: (sessionId) => isUnattendedTurn(store, sessionId),
    isFromApp: (sessionId) => isAppChat(store, sessionId),
    answers: { of: (sessionId) => store.customAnswers(sessionId), add: (sessionId, server) => store.addCustomAnswer(sessionId, server) },
  })
  cfg.mcpProxy.setCustom(custom)
  return custom
}

/** Asks the web app for the servers that are on, now and later. `onChange`: the tools that an agent program has changed. */
export function storedCustomServers(
  cfg: Pick<Config, 'callbackApps'>,
  custom: CustomMcp,
  log: Log,
  onChange: () => void,
  fetchImpl?: typeof fetch,
): StoredSecret {
  return new StoredSecret({
    target: cfg.callbackApps.madison!,
    route: 'mcp-servers',
    label: 'own MCP servers',
    // The feature is off in the web app: then there are none here.
    notFoundIsNone: true,
    log,
    ...(fetchImpl ? { fetchImpl } : {}),
    read: ({ servers }) => {
      const read = readCustomServers(servers)
      const leftOut = (servers as unknown[]).length - read.length
      if (leftOut > 0) log(`own MCP servers: ${leftOut} left out: in a form that this version does not know`)
      return read.length > 0 ? JSON.stringify(read) : null
    },
    // The log masks each key and address, and not the list as one text: it is long, and each change of a rule makes a new one.
    masks: (servers) => (JSON.parse(servers) as CustomServer[]).flatMap((server) => [server.url, ...secretsOf(server)]),
    use: (servers) => {
      if (custom.use(servers === null ? [] : (JSON.parse(servers) as CustomServer[]))) onChange()
    },
  })
}
