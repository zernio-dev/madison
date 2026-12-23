// The Claude login from the page (ZERNIO-5068, docs/user/claude-login.md): a button in place of a terminal command, on a self-hosted
// Madison in Docker. A small container of its own (`claude-login` of compose.yaml) runs this file. It starts Anthropic's own program,
// the unmodified `claude auth login`, and gives the page the link that the program made. The person logs in at Anthropic, and
// Anthropic sends their browser back to the program's own address, `http://localhost:<port>/callback`. The program keeps the login.
// The program listens inside the container only, so `CallbackRelay` passes that one request on to it. Nothing here keeps, logs or
// looks at what is in it, and nothing here opens a login file.

import { type ChildProcess, spawn, type SpawnOptions } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import net from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'

/** How long a person has to log in at Anthropic. */
const SIGN_IN_MS = 10 * 60_000
/** How long the program has to make its link. */
const LINK_MS = 30_000
/** Nobody asked for the state for this long: the page is gone. A browser asks at least once a minute, also for a page in the background. */
const UNWATCHED_MS = 3 * 60_000
/** A program that does not take SIGTERM. */
const KILL_MS = 2_000

/** Enough to know why the program stopped. It stays in memory, and it is never logged. */
const MAX_TEXT = 4_000

export type PortRange = { first: number; last: number }

/**
 * Why a login did not end signed in. `missing`: Claude Code is not installed. `no_link`: the program gave no link that this service
 * knows. `refused`: the person, or Anthropic, said no. `expired`: the time ran out. `ended`: any other end.
 */
export type SignInFailure = 'missing' | 'no_link' | 'refused' | 'expired' | 'ended'

/** What the page may know. Never a code, a token, or a line of the program other than its link. */
export type SignInState =
  | { state: 'idle' }
  | { state: 'waiting'; url: string; expiresAt: string }
  | { state: 'signed_in' }
  | { state: 'failed'; reason: SignInFailure }

const LINK_HOST = /^(?:[a-z0-9-]+\.)*(?:claude\.ai|claude\.com|anthropic\.com)$/

/** The program's link and the port that it comes back to, or null for anything that is not that link. */
export function readSignInLink(text: string, ports: PortRange): { url: string; port: number } | null {
  const word = text.trim()
  if (word.length > 4_000 || !URL.canParse(word)) return null
  const url = new URL(word)
  if (url.protocol !== 'https:' || !LINK_HOST.test(url.hostname) || url.username || url.password || url.port) return null
  const target = url.searchParams.get('redirect_uri') ?? ''
  if (!URL.canParse(target)) return null
  const back = new URL(target)
  const port = Number(back.port)
  if (back.protocol !== 'http:' || back.hostname !== 'localhost' || back.pathname !== '/callback' || back.search || back.hash) return null
  return port >= ports.first && port <= ports.last ? { url: url.href, port } : null
}

// ---- The relay

const MAX_HEAD = 16 * 1024
const MAX_ANSWER = 64 * 1024
const HEAD_MS = 10_000
/** The program answers after it has the login from Anthropic. */
const ANSWER_MS = 60_000
const MAX_CONNECTIONS = 8

const NOT_FOUND = 'HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'

/**
 * Whether these are the headers of the one request that the relay passes on: a browser that opens the program's callback as a page.
 * An image or a script of another site that points here is no such request.
 */
export function isCallback(head: string, port: number): boolean {
  const [first = '', ...lines] = head.split('\r\n')
  if (!/^GET \/callback\?[\x21-\x7e]+ HTTP\/1\.1$/.test(first)) return false
  const valuesOf = (name: string) =>
    lines
      .filter((line) => line.toLowerCase().startsWith(`${name}:`))
      .map((line) =>
        line
          .slice(name.length + 1)
          .trim()
          .toLowerCase(),
      )
  const hosts = valuesOf('host')
  return (
    hosts.length === 1 &&
    hosts[0] === `localhost:${port}` &&
    valuesOf('sec-fetch-dest').every((dest) => dest === 'document') &&
    valuesOf('content-length').length === 0 &&
    valuesOf('transfer-encoding').length === 0
  )
}

/**
 * What the program gets of the browser's request: its address line only. The browser also sends the cookies of `localhost` there, and
 * one of them is the login of Madison itself: the program must never see it.
 */
const requestOf = (head: string, port: number): string =>
  `${head.split('\r\n', 1)[0]}\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`

/**
 * Passes the callback of one login on to the program, which listens on this container's 127.0.0.1. It is open only while that
 * login runs, takes only `isCallback`, one at a time, and closes after the one that the program answered.
 */
export class CallbackRelay {
  private readonly servers: net.Server[] = []
  private readonly sockets = new Set<net.Socket>()
  private passing = false
  private done = false
  private readonly port: number

  private constructor(port: number) {
    this.port = port
  }

  /** `port`: the program's. `hosts` and `at`: this container's own addresses and the port, where Docker sends what arrives at `port`. */
  static async open(port: number, hosts: readonly string[], at = port): Promise<CallbackRelay> {
    const relay = new CallbackRelay(port)
    try {
      for (const host of hosts) await relay.listen(host, at)
      if (hosts.length === 0) throw new Error('no address to listen on')
    } catch (error) {
      relay.close()
      throw error
    }
    return relay
  }

  /** No new connection. What the program just answered may still reach the browser. */
  close(): void {
    this.done = true
    for (const server of this.servers.splice(0)) server.close()
    setTimeout(() => {
      for (const socket of this.sockets) socket.destroy()
    }, KILL_MS).unref()
  }

  private listen(host: string, at: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = net.createServer((socket) => this.take(socket))
      server.maxConnections = MAX_CONNECTIONS
      server.once('error', reject)
      server.listen(at, host, () => {
        server.off('error', reject)
        server.on('error', () => undefined)
        this.servers.push(server)
        resolve()
      })
    })
  }

  private keep(socket: net.Socket): void {
    this.sockets.add(socket)
    socket.on('error', () => socket.destroy())
    socket.once('close', () => this.sockets.delete(socket))
  }

  private take(browser: net.Socket): void {
    this.keep(browser)
    let head = Buffer.alloc(0)
    const timer = setTimeout(() => browser.destroy(), HEAD_MS)
    browser.once('close', () => clearTimeout(timer))
    const read = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk])
      const end = head.indexOf('\r\n\r\n')
      if (end < 0 && head.length <= MAX_HEAD) return
      browser.off('data', read)
      clearTimeout(timer)
      // Nothing after the headers is passed on: a GET has no body, and a second request needs a connection of its own.
      browser.resume()
      const text = end < 0 || end > MAX_HEAD ? '' : head.subarray(0, end).toString('latin1')
      head = Buffer.alloc(0)
      if (this.done || this.passing || !isCallback(text, this.port)) browser.end(NOT_FOUND)
      else this.pass(browser, requestOf(text, this.port))
    }
    browser.on('data', read)
  }

  private pass(browser: net.Socket, request: string): void {
    this.passing = true
    let size = 0
    const program = net.connect(this.port, '127.0.0.1', () => program.write(request))
    this.keep(program)
    const timer = setTimeout(() => program.destroy(), ANSWER_MS)
    program.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_ANSWER) return program.destroy()
      browser.write(chunk)
    })
    program.once('close', () => {
      clearTimeout(timer)
      browser.end()
      this.passing = false
      if (size > 0) this.close()
    })
    browser.once('close', () => program.destroy())
  }
}

/** The addresses of this container that others reach it at. */
const ownAddresses = (): string[] =>
  Object.values(networkInterfaces())
    .flat()
    .filter((address) => address !== undefined && address.family === 'IPv4' && !address.internal)
    .map((address) => address!.address)

// ---- The login

type Child = Pick<ChildProcess, 'pid' | 'stdout' | 'stderr' | 'once' | 'kill'>
type Spawn = (command: string, args: string[], opts: SpawnOptions) => Child

export type ClaudeSignInOptions = {
  executable: string
  /** infra/docker/claude-login-browser */
  browser: string
  home: string
  /** The service's own environment: only the proxy settings of it reach the program. */
  env: NodeJS.ProcessEnv
  ports: PortRange
  /** The first port that the relay listens on, one for each of `ports`. Without it, the same ones. */
  relayFirst?: number
  log: (line: string) => void
  spawn?: Spawn
  addresses?: () => string[]
  signInMs?: number
  linkMs?: number
  unwatchedMs?: number
}

const PROXY_SETTINGS = ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS']

/** The same environment as `scripts/setup --claude-login` gives the program: none of Madison's settings. */
export function signInEnv(env: NodeJS.ProcessEnv, home: string, browser: string, linkFile: string): NodeJS.ProcessEnv {
  const passed = PROXY_SETTINGS.flatMap((name) => (env[name] ? [[name, env[name]] as const] : []))
  return {
    ...Object.fromEntries(passed),
    HOME: home,
    USER: 'claude',
    LOGNAME: 'claude',
    SHELL: '/bin/bash',
    PATH: '/usr/local/bin:/usr/bin:/bin',
    LANG: 'C.UTF-8',
    TERM: 'dumb',
    DISABLE_AUTOUPDATER: '1',
    BROWSER: browser,
    MADISON_LINK_FILE: linkFile,
  }
}

type Running = {
  child: Child | null
  folder: string
  relay: CallbackRelay | null
  url: string | null
  expiresAt: number
  stoppedBy: 'cancel' | 'expired' | 'no_link' | null
  ended: boolean
}

/** One login at a time. `start` runs the program, or gives the login that runs; `report` says the state; `cancel` stops it. */
export class ClaudeSignIn {
  private running: Running | null = null
  private starting: Promise<SignInState> | null = null
  private last: SignInState = { state: 'idle' }
  private lookedAt = 0
  /** Every program that has not ended yet, also one that is being stopped. */
  private readonly live = new Set<Running>()
  private readonly opts: ClaudeSignInOptions

  constructor(opts: ClaudeSignInOptions) {
    this.opts = opts
  }

  /** The state, for a page that looks at it. */
  report(): SignInState {
    this.lookedAt = Date.now()
    const run = this.running
    return run?.url ? { state: 'waiting', url: run.url, expiresAt: new Date(run.expiresAt).toISOString() } : this.last
  }

  /** It answers when the link is there, or when the login failed. */
  start(): Promise<SignInState> {
    if (this.running?.url) return Promise.resolve(this.report())
    if (!this.starting) {
      const starting = this.run().finally(() => {
        if (this.starting === starting) this.starting = null
      })
      this.starting = starting
    }
    return this.starting
  }

  /** Stops the login that runs. A start right after it runs a new program, while the old one still ends. */
  cancel(): SignInState {
    const run = this.running
    this.running = null
    this.starting = null
    if (run) this.stop(run, 'cancel')
    this.last = { state: 'idle' }
    return this.last
  }

  /** For the end of the service: no program outlives it. */
  close(): void {
    this.cancel()
    for (const run of this.live) this.signal(run, 'SIGKILL')
  }

  private run(): Promise<SignInState> {
    const { executable, browser, home, env, ports, log } = this.opts
    this.last = { state: 'idle' }
    this.lookedAt = Date.now()
    const folder = mkdtempSync(join(tmpdir(), 'claude-login-'))
    const linkFile = join(folder, 'link')
    const run: Running = {
      child: null,
      folder,
      relay: null,
      url: null,
      expiresAt: Date.now() + (this.opts.signInMs ?? SIGN_IN_MS),
      stoppedBy: null,
      ended: false,
    }
    this.running = run
    this.live.add(run)

    return new Promise((resolve) => {
      let text = ''
      const timers: NodeJS.Timeout[] = []
      const end = (code: number | null, error?: NodeJS.ErrnoException) => {
        if (run.ended) return
        run.ended = true
        this.live.delete(run)
        for (const timer of timers) clearInterval(timer)
        run.relay?.close()
        rmSync(folder, { recursive: true, force: true })
        const state = stateOf(run, code, text, error)
        text = ''
        // A cancel, or a login that started after it, already says the state.
        if (this.running === run) {
          this.running = null
          this.last = state
        }
        log(`claude login: ${state.state === 'failed' ? state.reason : state.state}`)
        resolve(run.stoppedBy === 'cancel' ? { state: 'idle' } : state)
      }

      try {
        // The program also waits for a code on its input, so that stays open. A group of its own: a stop reaches all that it starts.
        run.child = (this.opts.spawn ?? spawn)(executable, ['auth', 'login', '--claudeai'], {
          cwd: home,
          env: signInEnv(env, home, browser, linkFile),
          stdio: ['pipe', 'pipe', 'pipe'],
          detached: true,
        })
      } catch (error) {
        return end(null, error as NodeJS.ErrnoException)
      }
      const read = (chunk: Buffer | string) => {
        text = (text + chunk.toString()).slice(-MAX_TEXT)
      }
      run.child.stdout?.on('data', read)
      run.child.stderr?.on('data', read)
      run.child.once('error', (error) => end(null, error))
      run.child.once('close', (code: number | null) => end(code))

      const linkBy = Date.now() + (this.opts.linkMs ?? LINK_MS)
      let opening = false
      timers.push(
        setInterval(() => {
          if (run.url || opening || run.stoppedBy) return
          const written = readLinkFile(linkFile)
          if (written === null) {
            if (Date.now() > linkBy) this.stop(run, 'no_link')
            return
          }
          const link = readSignInLink(written, ports)
          if (!link) return this.stop(run, 'no_link')
          opening = true
          const at = (this.opts.relayFirst ?? ports.first) + link.port - ports.first
          CallbackRelay.open(link.port, (this.opts.addresses ?? ownAddresses)(), at).then(
            (relay) => {
              if (run.ended || run.stoppedBy) return relay.close()
              run.relay = relay
              run.url = link.url
              resolve(this.report())
            },
            () => this.stop(run, 'no_link'),
          )
        }, 100),
        setInterval(() => {
          const unwatched = run.url !== null && Date.now() - this.lookedAt > (this.opts.unwatchedMs ?? UNWATCHED_MS)
          if (!run.stoppedBy && (unwatched || Date.now() > run.expiresAt)) this.stop(run, 'expired')
        }, 250),
      )
    })
  }

  private stop(run: Running, why: NonNullable<Running['stoppedBy']>): void {
    if (run.ended) return
    run.stoppedBy ??= why
    run.relay?.close()
    // Its link leads nowhere now. The program may still take a moment to end, and a start in that time is a new login.
    if (this.running === run && run.url) {
      this.running = null
      this.last = stateOf(run, null, '')
    }
    this.signal(run, 'SIGTERM')
    setTimeout(() => {
      if (!run.ended) this.signal(run, 'SIGKILL')
    }, KILL_MS).unref()
  }

  private signal(run: Running, signal: NodeJS.Signals): void {
    if (run.ended || !run.child) return
    try {
      if (run.child.pid) process.kill(-run.child.pid, signal)
      else run.child.kill(signal)
    } catch {
      // It ended just now.
    }
  }
}

function readLinkFile(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function stateOf(run: Running, code: number | null, text: string, error?: NodeJS.ErrnoException): SignInState {
  if (run.stoppedBy === 'cancel') return { state: 'idle' }
  if (run.stoppedBy) return { state: 'failed', reason: run.stoppedBy }
  if (error) return { state: 'failed', reason: error.code === 'ENOENT' ? 'missing' : 'ended' }
  if (code === 0 && run.url) return { state: 'signed_in' }
  // The program's words when Anthropic sends the person back without a code: they pressed Cancel there, or may not log in.
  return { state: 'failed', reason: /No authorization code/i.test(text) ? 'refused' : 'ended' }
}
