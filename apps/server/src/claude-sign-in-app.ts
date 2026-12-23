import { createHash, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import type { ClaudeSignIn, PortRange } from './claude-sign-in.ts'

const digest = (value: string) => createHash('sha256').update(value).digest()

const portOf = (value: string | undefined, name: string): number => {
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1024 || port > 65_535) throw new Error(`${name} must be a port from 1024 to 65535`)
  return port
}

/** How many ports the program chooses from. Its own connections use them too, so one is not enough. compose.yaml publishes as many. */
const PORTS = 8

/** Only a self-hosted Madison has this login. */
export function readSignInSettings(env: NodeJS.ProcessEnv): { token: string; port: number; ports: PortRange } {
  if (env.MADISON_AUTH !== 'local') throw new Error('this login is only for a self-hosted Madison (MADISON_AUTH=local)')
  const token = env.MADISON_AGENT_TOKEN
  if (!token) throw new Error('MADISON_AGENT_TOKEN is not set')
  const ports = {
    first: portOf(env.MADISON_LOGIN_PORT_FIRST, 'MADISON_LOGIN_PORT_FIRST'),
    last: portOf(env.MADISON_LOGIN_PORT_LAST, 'MADISON_LOGIN_PORT_LAST'),
  }
  if (ports.last - ports.first !== PORTS - 1) throw new Error(`MADISON_LOGIN_PORT_LAST must be ${PORTS - 1} above MADISON_LOGIN_PORT_FIRST`)
  return { token, port: portOf(env.PORT ?? '8789', 'PORT'), ports }
}

/** `GET /sign-in` (the state), `POST /sign-in` (start), `POST /sign-in/cancel`. All need the token; `GET /health` says only that it runs. */
export function createSignInApp(signIn: Pick<ClaudeSignIn, 'report' | 'start' | 'cancel'>, token: string): Hono {
  const wanted = digest(`Bearer ${token}`)
  const app = new Hono()
  app.get('/health', (c) => c.json({ ok: true }))
  app.use(async (c, next) => {
    if (!timingSafeEqual(digest(c.req.header('authorization') ?? ''), wanted))
      return c.json({ ok: false, error: { code: 'unauthorized', message: 'Unauthorized' } }, 401)
    c.header('cache-control', 'no-store')
    return next()
  })
  app.get('/sign-in', (c) => c.json({ ok: true, signIn: signIn.report() }))
  app.post('/sign-in', async (c) => c.json({ ok: true, signIn: await signIn.start() }))
  app.post('/sign-in/cancel', (c) => c.json({ ok: true, signIn: signIn.cancel() }))
  return app
}
