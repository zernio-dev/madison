// The service of the login container (`claude-login` of compose.yaml): the Claude login that the page starts (claude-sign-in.ts). Only
// the web app reaches it, on a network that the agent is not on, with MADISON_AGENT_TOKEN. It has no model key and no database.

import { existsSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { ClaudeSignIn } from './claude-sign-in.ts'
import { createSignInApp, readSignInSettings } from './claude-sign-in-app.ts'

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`)

let settings: ReturnType<typeof readSignInSettings>
try {
  settings = readSignInSettings(process.env)
  // A file that the image puts in that folder: without it, this is another part of the volume.
  if (!existsSync('/data/claude/.bash_profile')) throw new Error('/data/claude is not the folder of Claude Code')
} catch (error) {
  log(`FATAL ${(error as Error).message}`)
  process.exit(1)
}
const signIn = new ClaudeSignIn({
  executable: '/usr/local/bin/claude',
  browser: '/app/claude-login-browser',
  home: '/data/claude',
  env: process.env,
  ports: settings.ports,
  // compose.yaml publishes these. They are not the program's own ones, which its connections to Anthropic can hold.
  relayFirst: 8790,
  log,
})
const server = serve({ fetch: createSignInApp(signIn, settings.token).fetch, port: settings.port, hostname: '0.0.0.0' }, () =>
  log('claude login: ready'),
)
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, () => {
    signIn.close()
    server.close()
    process.exit(0)
  })
