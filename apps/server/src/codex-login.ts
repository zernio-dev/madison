// The ChatGPT sign-in of Codex (docs/user/model-providers.md). Codex signs in with its own device flow: from
// the page's button, which this service runs (`CodexDeviceSignIn` below), or in a terminal (`signInCommand`). Codex runs as this
// service's user, also with AGENT_USER, and keeps its sign-in in Madison's own folder (CODEX_HOME=<data folder>/codex, mode 0700):
// the agent user, which runs Claude Code and its file tools, cannot read it. `codex login status` gives the kind of sign-in only:
// the line that Codex prints names a part of an API key, so it goes to no log, no answer and no event. This service never reads
// Codex's login file: it only looks at the file's time, size and inode (`loginFileStamp`), to see that a sign-in changed it.
//
// `codex login status` reads that file only: it does not ask OpenAI. A ChatGPT sign-in that expired or was revoked still reads
// `chatgpt` there. So a turn that Codex refused (`unauthorized`) marks the access in use as refused (`CodexLoginWatch.refused`):
// the login, as `codexLogin: 'refused'` in /health, which the web app's gate takes as a sign-in needed; or the API key, as
// `codexKeyRefused`. A turn that works clears it; a finished device sign-in or a changed login file clears the login's; another
// key, address or login is another access, which the refusal of the old one does not name.

import { type ChildProcess, execFile, spawn, type SpawnOptions } from 'node:child_process'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

export type CodexLogin = 'chatgpt' | 'api_key' | 'none' | 'missing' | 'unknown'
/** What /health says: `refused` while the login in use was refused and no sign-in changed it since. */
export type CodexLoginReport = CodexLogin | 'refused'

type Exec = (command: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => Promise<{ stdout: string; stderr?: string }>

const execFileAsync = promisify(execFile)
const defaultExec: Exec = (command, args, opts) =>
  execFileAsync(command, args, { ...opts, encoding: 'utf8', timeout: 20_000, maxBuffer: 64 * 1024 })

/** Madison's own Codex folder, where the Codex runtime keeps its login: `<data folder>/codex`. */
export const codexHome = (dataDir: string): string => join(dataDir, 'codex')

/**
 * The time, size and inode of Codex's login file (`auth.json` in its folder), never its content: a sign-in rewrites it. Null
 * where there is none, or it cannot be looked at.
 */
export function loginFileStamp(home: string): string | null | undefined {
  try {
    const s = statSync(join(home, 'auth.json'))
    return `${s.mtimeMs}:${s.size}:${s.ino}`
  } catch (err) {
    // No file is null; a look that failed (EMFILE, EACCES) is undefined: the watch keeps the last stamp it saw.
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined
  }
}

/** A word of a command line that a person copies: in single quotes, unless it is plain. */
const shellWord = (word: string): string => (/^[\w./:=@%+-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`)

/**
 * The command that signs Codex in to ChatGPT, for the page to show: Codex's own device flow, as this service's user, with Madison's
 * CODEX_HOME. In the image `docker compose exec` runs as that user by default.
 */
export function signInCommand(setup: 'computer' | 'docker', home: string, executable = 'codex'): string {
  // Only the value is quoted: a shell takes `NAME='a b'` as a setting, and `'NAME=a b'` as a program.
  const setting = `CODEX_HOME=${shellWord(home)}`
  if (setup === 'docker') return `docker compose exec agent env ${setting} ${shellWord(executable)} login --device-auth`
  return `${setting} ${shellWord(executable)} login --device-auth`
}

/**
 * Only what Codex needs to find its own login: no key, no token and no other setting of this service. CODEX_HOME is Madison's
 * Codex folder (`codexHome`), the one that the Codex runtime and the sign-in command use, whatever this service's own is.
 */
export function codexStatusEnv(env: NodeJS.ProcessEnv, home?: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const name of ['PATH', 'HOME', 'CODEX_HOME', 'LANG'] as const) if (env[name]) out[name] = env[name]
  if (home) out.CODEX_HOME = home
  return out
}

/** The kind of sign-in from what `codex login status` printed and its exit code. Nothing of the text is kept. */
export function readCodexStatus(text: string, exitCode: number | string | null): CodexLogin {
  if (exitCode === 'ENOENT' || exitCode === 127) return 'missing'
  if (/not logged in/i.test(text)) return 'none'
  if (exitCode === 0) {
    if (/chatgpt/i.test(text)) return 'chatgpt'
    if (/api key/i.test(text)) return 'api_key'
  }
  return 'unknown'
}

/** Runs `codex login status`. A Codex that is not installed is `missing`; one that does not answer is `unknown`. */
export async function codexLoginStatus(
  executable: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  exec: Exec = defaultExec,
  home?: string,
): Promise<CodexLogin> {
  try {
    const { stdout, stderr } = await exec(executable, ['login', 'status'], { cwd, env: codexStatusEnv(env, home) })
    return readCodexStatus(`${stdout}\n${stderr ?? ''}`, 0)
  } catch (err) {
    const e = err as { code?: number | string; stdout?: string; stderr?: string; killed?: boolean }
    if (e.killed) return 'unknown'
    return readCodexStatus(`${e.stdout ?? ''}\n${e.stderr ?? ''}`, e.code ?? null)
  }
}

export type CodexLoginWatchOptions = {
  /**
   * The access Codex uses now (runtime/codex-keys.ts codexAccess): its login, or an API key, and an id that changes with it
   * (accessDigest: a digest, never the key).
   */
  access?: () => { kind: 'login' | 'key'; id: string }
  /** The stamp of the login file (`loginFileStamp`); undefined when the look failed. */
  stamp?: () => string | null | undefined
  /**
   * The login file changed (a sign-in, from the page or a terminal, or Codex's own refresh): main.ts renews the Codex chats, so
   * none goes on with an app-server that may keep the old tokens.
   */
  onLoginFile?: () => void
}

/** The last state, for `GET /health`, and a new look on `POST /codex-login/check`. One look at a time. */
export class CodexLoginWatch {
  private state: CodexLogin = 'unknown'
  private running: Promise<CodexLogin> | null = null
  private look: () => Promise<CodexLogin>
  private opts: CodexLoginWatchOptions
  /** Set while Codex refused its login: the stamp of the login file then. Undefined when not refused. */
  private refusedAt: string | null | undefined = undefined
  /** Set while Codex refused an API key: the id of that access. Undefined when not refused. */
  private refusedKey: string | undefined = undefined
  /** The last stamp seen (undefined before the first look): a look at the file that failed for a moment changes nothing. */
  private lastStamp: string | null | undefined = undefined
  /** For the authed routes only: it names a folder of this computer, so `/health` does not give it. */
  readonly signInCommand: string

  constructor(look: () => Promise<CodexLogin>, command: string, opts: CodexLoginWatchOptions = {}) {
    this.look = look
    this.signInCommand = command
    this.opts = opts
  }

  /** `refused` while the login was refused and no sign-in changed it since, else what `codex login status` said. */
  report(): CodexLoginReport {
    return this.refusedAt !== undefined && (this.state === 'chatgpt' || this.state === 'api_key') ? 'refused' : this.state
  }

  /**
   * While `report()` is `refused`: which login of `codex login` Codex refused, its ChatGPT sign-in or the API key that it signed
   * in with (`codex login --with-api-key`), so the page does not call a refused key an expired ChatGPT sign-in. Else null.
   */
  refusedLogin(): 'chatgpt' | 'api_key' | null {
    return this.report() === 'refused' ? (this.state as 'chatgpt' | 'api_key') : null
  }

  /** Whether Codex refused the API key it uses now (OPENAI_API_KEY, a typed key, or none for a chosen endpoint). */
  keyRefused(): boolean {
    return this.refusedKey !== undefined && this.refusedKey === this.accessId()
  }

  /** What Codex uses now: an API key (also one that it signed in with), or the ChatGPT login. */
  accessKind(): 'key' | 'login' {
    return this.opts.access?.().kind === 'key' || this.state === 'api_key' ? 'key' : 'login'
  }

  /**
   * The id of the access in use now, kept by a turn at its start and given back with its refusal or its success. A key's is
   * its digest (another key, address or login is another access); the login's adds the stamp of its file, so a sign-in made
   * while a turn ran is another access too.
   */
  accessId(): string | null {
    const access = this.opts.access?.()
    if (!access) return null
    return access.kind === 'key' ? access.id : `${access.id}:${this.stampNow() ?? 'no-file'}`
  }

  private stampNow(): string | null {
    const stamp = this.opts.stamp?.()
    if (stamp !== undefined) {
      const changed = this.lastStamp !== undefined && stamp !== this.lastStamp
      this.lastStamp = stamp
      if (changed) this.opts.onLoginFile?.()
    }
    return this.lastStamp ?? null
  }

  /** Whether an event of a turn that started on `turnAccess` says something of the access in use now. */
  private current(turnAccess: string | null | undefined): boolean {
    const now = this.accessId()
    return turnAccess === null || turnAccess === undefined || now === null || turnAccess === now
  }

  /**
   * Codex refused a turn (`unauthorized`): the access in use is refused, and the login is looked at again. A turn that started on
   * another access (a key typed or removed, an endpoint chosen, a sign-in made while it ran) says nothing of this one.
   */
  refused(turnAccess?: string | null): void {
    if (!this.current(turnAccess)) return
    if ((this.opts.access?.().kind ?? 'login') === 'key') this.refusedKey = this.accessId() ?? undefined
    else this.refusedAt = this.stampNow()
    void this.check()
  }

  /** A Codex turn worked, on the access in use now: that access is not refused (a key's turn says nothing of the login). */
  worked(turnAccess?: string | null): void {
    if (!this.current(turnAccess)) return
    if ((this.opts.access?.().kind ?? 'login') === 'key') this.refusedKey = undefined
    else this.refusedAt = undefined
  }

  /** A device sign-in finished: the login is not refused (a refused key, which wins over the login, stays). */
  signedIn(): void {
    this.refusedAt = undefined
    this.stampNow()
  }

  check(): Promise<CodexLogin> {
    this.running ??= this.look()
      .catch((): CodexLogin => 'unknown')
      .then((state) => {
        this.state = state
        // A sign-in in a terminal rewrites the login file: the refusal was of the old one.
        const stamp = this.stampNow()
        if (this.refusedAt !== undefined && stamp !== this.refusedAt) this.refusedAt = undefined
        return state
      })
      .finally(() => {
        this.running = null
      })
    return this.running
  }
}

// ---- The device sign-in from the page: a button in place of the terminal command.
// This service runs `codex login --device-auth` itself, as the user that Codex runs as, with Madison's CODEX_HOME and the same few
// settings as `codex login status`. It reads what Codex prints in memory, only until it has the link and the one-time code, and keeps
// those two: the rest of the text is dropped, and none of it goes to a log. Codex writes its login into CODEX_HOME itself; this service
// never reads that file. When Codex ends, `codex login status` says whether the sign-in worked.

/** What the page may know of a device sign-in. Never a token, never a line of Codex's text other than the link and the code. */
export type DeviceSignInState =
  | { state: 'idle' }
  | { state: 'waiting'; url: string; code: string; expiresAt: string }
  | { state: 'signed_in' }
  | { state: 'failed'; reason: DeviceSignInFailure }

/**
 * Why a device sign-in did not end signed in. `missing`: Codex is not installed. `no_code`: Codex printed no link and code that this
 * service knows. `ended`: Codex stopped before a sign-in that `codex login status` confirms. `expired`: the code's time ran out.
 */
export type DeviceSignInFailure = 'missing' | 'no_code' | 'ended' | 'expired'

/** Codex's codes live 15 minutes; the sign-in waits a little longer for its last answer, then stops. */
const DEVICE_SIGN_IN_MS = 16 * 60_000
/** How long Codex has to print the link and the code. */
const DEVICE_START_MS = 30_000
/** The most text that is kept while the link and the code are not there yet. */
const MAX_TEXT = 16 * 1024

/** The hosts whose link the page may show: OpenAI's own. */
const LINK_HOST = /^(?:[a-z0-9-]+\.)*(?:openai\.com|chatgpt\.com)$/

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g

/**
 * The link and the one-time code from what `codex login --device-auth` printed so far, or null while one of them is not there. The
 * link is an https address on a host of OpenAI, with no user or password in it; the code is letters and digits in groups with dashes.
 */
export function readDeviceAuth(text: string): { url: string; code: string } | null {
  const plain = text.replace(ANSI, '')
  // The code is on a line of its own, and the line has ended: a code that is still arriving is not taken.
  const codeMatch = /^[ \t]*([A-Z0-9]{4,8}(?:-[A-Z0-9]{4,8}){1,3})[ \t]*\r?\n/m.exec(plain)
  if (!codeMatch?.[1]) return null
  // The link is the last one of OpenAI before the code: the one that the steps name.
  let url: string | null = null
  for (const [word] of plain.slice(0, codeMatch.index).matchAll(/https:\/\/[^\s"'<>]+/g)) {
    const parsed = URL.canParse(word) ? new URL(word) : null
    if (parsed && LINK_HOST.test(parsed.hostname) && !parsed.username && !parsed.password && !parsed.port) url = parsed.href
  }
  return url ? { url, code: codeMatch[1] } : null
}

type Child = Pick<ChildProcess, 'pid' | 'stdout' | 'stderr' | 'once' | 'kill'>
type Spawn = (command: string, args: string[], opts: SpawnOptions) => Child

const defaultSpawn: Spawn = (command, args, opts) => spawn(command, args, opts)

export type DeviceSignInOptions = {
  executable: string
  cwd: string
  env: NodeJS.ProcessEnv
  home: string
  /** `codex login status`, after Codex ended: the watch of `GET /health`; a sign-in that worked clears a refusal. */
  watch: Pick<CodexLoginWatch, 'check' | 'signedIn'>
  log: (line: string) => void
  spawn?: Spawn
  timeoutMs?: number
  startMs?: number
}

type Running = {
  child: Child
  url: string | null
  code: string | null
  expiresAt: number
  /** Set when this service stopped it: a cancel, or the time ran out. */
  stoppedBy: 'cancel' | 'expired' | null
  ended: boolean
}

/**
 * One device sign-in at a time. `start` runs Codex, or gives the one that runs; `report` says the state; `cancel` stops it. The
 * login itself stays where Codex writes it.
 */
export class CodexDeviceSignIn {
  private running: Running | null = null
  private starting: Promise<DeviceSignInState> | null = null
  private last: DeviceSignInState = { state: 'idle' }
  /** Each start and each cancel makes a new one: a late answer of an older sign-in changes nothing. */
  private generation = 0
  private readonly spawnFn: Spawn
  private readonly opts: DeviceSignInOptions
  /** Every Codex that has not ended yet, also one being stopped after a cancel: the service's stop reaches all of them. */
  private readonly live = new Set<Running>()

  constructor(opts: DeviceSignInOptions) {
    this.opts = opts
    this.spawnFn = opts.spawn ?? defaultSpawn
  }

  report(): DeviceSignInState {
    const run = this.running
    if (run?.url && run.code) return { state: 'waiting', url: run.url, code: run.code, expiresAt: new Date(run.expiresAt).toISOString() }
    return this.last
  }

  /** Starts a sign-in, or gives the one that runs. It answers when Codex printed the link and the code, or failed. */
  start(): Promise<DeviceSignInState> {
    if (this.running?.url) return Promise.resolve(this.report())
    if (!this.starting) {
      const starting = this.run().finally(() => {
        if (this.starting === starting) this.starting = null
      })
      this.starting = starting
    }
    return this.starting
  }

  /**
   * Stops the sign-in that runs. The page then shows the button again, at once: a start right after this runs a new Codex, while
   * the old one still ends.
   */
  cancel(): DeviceSignInState {
    this.generation++
    const run = this.running
    this.running = null
    this.starting = null
    if (run) {
      run.stoppedBy = 'cancel'
      this.stop(run)
    }
    this.last = { state: 'idle' }
    return this.last
  }

  /** For the service's stop: no Codex outlives it, also one that does not take SIGTERM. */
  close(): void {
    this.cancel()
    for (const run of this.live) this.signal(run, 'SIGKILL')
  }

  private run(): Promise<DeviceSignInState> {
    const { executable, cwd, env, home } = this.opts
    const generation = ++this.generation
    this.last = { state: 'idle' }
    let child: Child
    try {
      child = this.spawnFn(executable, ['login', '--device-auth'], {
        cwd,
        env: codexStatusEnv(env, home),
        stdio: ['ignore', 'pipe', 'pipe'],
        // A group of its own, so that a stop also reaches what Codex starts (an npm install starts the real program).
        detached: true,
      })
    } catch (err) {
      return Promise.resolve(this.fail((err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'ended'))
    }
    const run: Running = {
      child,
      url: null,
      code: null,
      expiresAt: Date.now() + (this.opts.timeoutMs ?? DEVICE_SIGN_IN_MS),
      stoppedBy: null,
      ended: false,
    }
    this.running = run
    this.live.add(run)

    return new Promise<DeviceSignInState>((resolve) => {
      let text = ''
      let answered = false
      const answer = (state: DeviceSignInState) => {
        if (answered) return
        answered = true
        resolve(state)
      }
      const expire = () => {
        run.stoppedBy = 'expired'
        this.stop(run)
      }
      const startTimer = setTimeout(expire, this.opts.startMs ?? DEVICE_START_MS)
      const endTimer = setTimeout(expire, run.expiresAt - Date.now())
      startTimer.unref?.()
      endTimer.unref?.()

      const read = (chunk: Buffer | string) => {
        if (run.url) return
        text = (text + chunk.toString()).slice(-MAX_TEXT)
        const found = readDeviceAuth(text)
        if (!found) return
        run.url = found.url
        run.code = found.code
        text = ''
        clearTimeout(startTimer)
        answer(this.report())
      }
      child.stdout?.on('data', read)
      child.stderr?.on('data', read)

      const end = (exitCode: number | null, spawnError?: NodeJS.ErrnoException) => {
        if (run.ended) return
        run.ended = true
        this.live.delete(run)
        clearTimeout(startTimer)
        clearTimeout(endTimer)
        text = ''
        if (this.running === run) this.running = null
        if (run.stoppedBy === 'cancel' || generation !== this.generation) return answer({ state: 'idle' })
        if (spawnError) return answer(this.fail(spawnError.code === 'ENOENT' ? 'missing' : 'ended'))
        if (run.stoppedBy === 'expired') return answer(this.fail(run.url ? 'expired' : 'no_code'))
        if (!run.url || !run.code) return answer(this.fail(exitCode === 127 ? 'missing' : 'no_code'))
        // A sign-in that Codex refused (denied, or its code ran out) failed, even when an older login is still there: the status
        // below would say ChatGPT for that one. The page's state of the login is renewed all the same.
        if (exitCode !== 0) {
          void this.opts.watch.check().catch(() => 'unknown' as const)
          return answer(this.fail('ended'))
        }
        // Codex says it signed in; `codex login status` confirms it. Until it answers, the page keeps waiting.
        this.last = { state: 'waiting', url: run.url, code: run.code, expiresAt: new Date(run.expiresAt).toISOString() }
        void this.opts.watch
          .check()
          .catch(() => 'unknown' as const)
          .then((login) => {
            if (generation !== this.generation) return
            if (login === 'chatgpt') {
              this.opts.watch.signedIn()
              this.last = { state: 'signed_in' }
            } else this.fail('ended')
          })
      }
      child.once('error', (err: Error) => end(null, err as NodeJS.ErrnoException))
      // `close` comes after the last output. A program that Codex started could keep the pipes open after Codex ended: then, after
      // `exit` and a short wait, the group is killed (it still has that program, so its id is not free for another) and the run ends.
      child.once('exit', (exitCode: number | null) =>
        setTimeout(() => {
          this.signal(run, 'SIGKILL')
          end(exitCode)
        }, 2_000).unref?.(),
      )
      child.once('close', (exitCode: number | null) => end(exitCode))
    })
  }

  private fail(reason: DeviceSignInFailure): DeviceSignInState {
    this.last = { state: 'failed', reason }
    this.opts.log(`codex device login: ${reason}`)
    return this.last
  }

  private stop(run: Running): void {
    this.signal(run, 'SIGTERM')
    setTimeout(() => this.signal(run, 'SIGKILL'), 2_000).unref?.()
  }

  private signal(run: Running, name: NodeJS.Signals): void {
    if (run.ended) return
    const { child } = run
    try {
      // The whole group; the child alone when there is no group (a test double).
      if (child.pid) process.kill(-child.pid, name)
      else child.kill(name)
    } catch {
      try {
        child.kill(name)
      } catch {
        // It has ended.
      }
    }
  }
}
