// A read-only mirror of the product's code repository (CODE_REPO_URL) for Madison to grep
// and read when staff ask how the product behaves: which code fires a conversion, what a webhook does, what changed
// recently. The service clones it once, fast-forwards it to origin/main before each conversation starts,
// and exposes `sync_codebase` so Madison can pull mid-conversation. Madison never edits it and never
// installs or builds anything in it (the deny rules in .claude/settings.json enforce the first part).

import { tool } from '@anthropic-ai/claude-agent-sdk'
import type { SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { Config } from './config.ts'

const execFileAsync = promisify(execFile)

/** Runs git. `env` is added to the environment of that one process (never to its arguments). */
export type Exec = (cwd: string | null, args: string[], env?: Record<string, string>) => Promise<string>

export type Head = { sha: string; date: string; subject: string }
export type SyncResult = {
  dir: string
  head: Head
  /** Commits that arrived with this sync, newest first; empty when nothing changed or the sync was skipped. */
  commits: string[]
  /** True when the mirror was not fetched: synced less than `minIntervalMs` ago. */
  skipped: boolean
}

/** Commits listed in a sync result, at most. */
const COMMITS_MAX = 30

export class CodebaseError extends Error {
  code: 'cloning' | 'missing' | 'git_failed'
  constructor(code: CodebaseError['code'], message: string) {
    super(message)
    this.code = code
  }
}

const MASK = '***'

// The rule of URL_USERINFO in packages/errors/src/redact-url-secrets.ts:
// the user and password between `://` and `@` in any URL of a text, raw or percent-encoded.
const URL_USERINFO = /((?::|%(?:25)*3a)(?:\/|%(?:25)*2f){2})(?:(?!%(?:25)*(?:2f|3f|23|26))[^\s/?#&@"'<>\\])+?(@|%(?:25)*40)/gi
// Shorter parts are masked inside a URL only: as loose text they would hit ordinary words.
const LOOSE_PART_MIN = 8

/** `scheme://user:password@host`: a secret that a command line or a .git/config would show. */
const USERINFO_IN_URL = /^[a-z][a-z\d+.-]*:\/\/[^/?#@\s]*:[^/?#@\s]+@/i

export type RepoCredential = { user: string; password: string }

/**
 * A repository URL in two parts: the URL without the user and password, and those two (null when the URL has none).
 * A URL with only a user (`https://TOKEN@host/...`) is a token as the user, as GitHub takes it: git sends `TOKEN:`.
 * Only `http(s)` URLs are split: the user of `ssh://git@host/...` is a name, not a secret.
 */
export function splitRepoUrl(url: string): { cleanUrl: string; credential: RepoCredential | null } {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { cleanUrl: url, credential: null }
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || (!parsed.username && !parsed.password))
    return { cleanUrl: url, credential: null }
  const decode = (part: string): string => {
    try {
      return decodeURIComponent(part)
    } catch {
      return part
    }
  }
  const credential = { user: decode(parsed.username), password: decode(parsed.password) }
  parsed.username = ''
  parsed.password = ''
  return { cleanUrl: parsed.toString(), credential }
}

/**
 * The environment that gives git the credential for one host, in memory only (a command line is visible to other
 * users in /proc, and a `remote.origin.url` is written to the mirror's .git/config). `base` is the environment it adds to.
 */
export function gitAuthEnv(
  cleanUrl: string,
  credential: RepoCredential | null,
  base: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const env: Record<string, string> = { GIT_TERMINAL_PROMPT: '0' }
  if (!credential) return env
  const at = Number.parseInt(base.GIT_CONFIG_COUNT ?? '', 10)
  const n = Number.isInteger(at) && at >= 0 ? at : 0
  const url = new URL(cleanUrl)
  env.GIT_CONFIG_COUNT = String(n + 1)
  env[`GIT_CONFIG_KEY_${n}`] = `http.${url.protocol}//${url.host}/.extraheader`
  env[`GIT_CONFIG_VALUE_${n}`] = `Authorization: Basic ${basicToken(credential)}`
  return env
}

const basicToken = (c: RepoCredential): string => Buffer.from(`${c.user}:${c.password}`).toString('base64')

/** The user and password of a URL, as written in it and decoded, longest first; none when it does not parse. */
function urlCredentials(url: string): string[] {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return []
  }
  const parts = new Set<string>()
  for (const part of [parsed.username, parsed.password]) {
    parts.add(part)
    try {
      parts.add(decodeURIComponent(part))
    } catch {}
  }
  // The same pair as it stands in the Authorization header.
  const credential = splitRepoUrl(url).credential
  if (credential) parts.add(basicToken(credential))
  return [...parts].filter((part) => part.length >= LOOSE_PART_MIN).sort((a, b) => b.length - a.length)
}

/**
 * The text with the credentials of a repository URL masked: the user and password of every URL in it, and those of
 * `url` wherever they stand alone (git can echo them in its own words). For log lines, errors and tool results.
 */
export function redactUrlCredentials(text: string, url = ''): string {
  let out = text.replace(URL_USERINFO, `$1${MASK}$2`)
  for (const part of urlCredentials(url)) out = out.replaceAll(part, MASK)
  return out
}

/** The first line of an error, its credentials masked first (git's own stderr follows that line in an exec error). */
const firstLine = (err: unknown, url: string): string =>
  redactUrlCredentials((err as Error)?.message ?? String(err), url).split('\n')[0] ?? ''

const FORCED_INTERVAL_MS = 30_000

export class CodeMirror {
  readonly dir: string
  /** As configured: it may carry a token. Only for masking; git gets `cleanUrl` and `env`. */
  readonly url: string
  readonly cleanUrl: string
  private env: Record<string, string>
  private scrubbed = false
  /** Set when the URL has a user and password that `splitRepoUrl` cannot take out: git must not get such a URL. */
  private refusal: string | null = null
  private exec: Exec
  private log: (msg: string) => void
  private minIntervalMs: number
  /** The same for a sync with `force`, and for the one after a failure: the calls of all chats wait in one line. */
  private forcedIntervalMs: number
  private failed: { at: number; err: CodebaseError } | null = null
  private chain: Promise<unknown> = Promise.resolve()
  private cloning = false
  private lastSyncAt = 0

  constructor(dir: string, url: string, opts: { exec?: Exec; log?: (msg: string) => void; minIntervalMs?: number } = {}) {
    this.dir = dir
    this.url = url
    const { cleanUrl, credential } = splitRepoUrl(url)
    this.cleanUrl = cleanUrl
    if (credential === null && USERINFO_IN_URL.test(url))
      this.refusal =
        'CODE_REPO_URL has a user and password that cannot be kept out of git; use an https URL (a token goes in it as user:token)'
    this.env = gitAuthEnv(cleanUrl, credential)
    this.exec =
      opts.exec ??
      (async (cwd, args, env) => {
        const { stdout } = await execFileAsync('git', args, {
          cwd: cwd ?? undefined,
          encoding: 'utf8',
          timeout: cwd === null ? 15 * 60_000 : 120_000,
          maxBuffer: 16 * 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
        })
        return stdout
      })
    // Every line goes through the mask: the URL may carry a token (https://user:token@host/...).
    const log = opts.log ?? (() => {})
    this.log = (msg) => log(redactUrlCredentials(msg, url))
    this.minIntervalMs = opts.minIntervalMs ?? 5 * 60_000
    this.forcedIntervalMs = Math.min(FORCED_INTERVAL_MS, this.minIntervalMs)
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn)
    this.chain = next.catch(() => {})
    return next
  }

  /**
   * An older mirror may hold a URL with a user and password in its .git/config (the agent can read that file).
   * Once, before the first fetch: when it does, replace it with the URL without them.
   */
  private async scrubOrigin(): Promise<void> {
    if (this.scrubbed) return
    try {
      const current = (await this.exec(this.dir, ['config', '--get', 'remote.origin.url'])).trim()
      if (splitRepoUrl(current).credential !== null) {
        await this.exec(this.dir, ['remote', 'set-url', 'origin', this.cleanUrl])
        this.log("codebase: removed the credential from the mirror's origin URL")
      }
      // Only a check that worked counts: after a failure the next sync tries again.
      this.scrubbed = true
    } catch (err) {
      this.log(`codebase: could not check the mirror's origin URL: ${firstLine(err, this.url)}`)
    }
  }

  /** A usable clone exists (HEAD resolves). */
  async isReady(): Promise<boolean> {
    if (!existsSync(join(this.dir, '.git'))) return false
    try {
      await this.exec(this.dir, ['rev-parse', '--verify', '-q', 'HEAD'])
      return true
    } catch {
      return false
    }
  }

  /** Clones the repository when missing or broken. Runs in the background at startup; errors are logged. */
  ensure(): Promise<void> {
    return this.serial(async () => {
      if (this.refusal) {
        this.log(`codebase: ${this.refusal}`)
        throw new CodebaseError('git_failed', this.refusal)
      }
      if (await this.isReady()) {
        await this.scrubOrigin()
        return
      }
      this.cloning = true
      try {
        if (existsSync(this.dir)) rmSync(this.dir, { recursive: true, force: true })
        mkdirSync(dirname(this.dir), { recursive: true })
        this.log(`codebase: cloning ${this.cleanUrl} into ${this.dir}`)
        await this.exec(null, ['clone', '--quiet', '--single-branch', '--branch', 'main', '--no-tags', this.cleanUrl, this.dir], this.env)
        this.scrubbed = true
        const head = await this.head()
        this.lastSyncAt = Date.now()
        this.log(`codebase: cloned, at ${head.sha.slice(0, 7)} (${head.date}) ${head.subject}`)
      } catch (err) {
        const line = firstLine(err, this.url)
        this.log(`codebase: clone failed: ${line}`)
        throw new CodebaseError('git_failed', line)
      } finally {
        this.cloning = false
      }
    })
  }

  async head(): Promise<Head> {
    const out = await this.exec(this.dir, ['log', '-1', '--format=%H%x1f%ad%x1f%s', '--date=iso-strict'])
    const [sha = '', date = '', subject = ''] = out.trim().split('\x1f')
    return { sha, date, subject }
  }

  /**
   * Brings the mirror to origin/main (hard reset: it is read-only, so anything else in it is noise).
   * Within `minIntervalMs` of the last sync (with `force`, 30 seconds), it only reports the current head.
   */
  sync(opts: { force?: boolean } = {}): Promise<SyncResult> {
    if (this.cloning)
      return Promise.reject(new CodebaseError('cloning', 'the codebase mirror is still being cloned; try again in a minute'))
    return this.serial(async () => {
      try {
        return await this.syncNow(opts)
      } catch (err) {
        // Callers log the message as it is (agent.ts at a session's start): any other error is masked here too.
        if (err instanceof CodebaseError) throw err
        throw new CodebaseError('git_failed', firstLine(err, this.url))
      }
    })
  }

  private async syncNow(opts: { force?: boolean }): Promise<SyncResult> {
    if (this.refusal) throw new CodebaseError('git_failed', this.refusal)
    if (!(await this.isReady()))
      throw new CodebaseError('missing', `no codebase mirror at ${this.dir}; the service clones it at startup, check its log`)
    // Also for a sync that is skipped: a failed check must not wait for the interval.
    await this.scrubOrigin()
    if (this.failed && Date.now() - this.failed.at < this.forcedIntervalMs) throw this.failed.err
    if (Date.now() - this.lastSyncAt < (opts.force ? this.forcedIntervalMs : this.minIntervalMs)) {
      return { dir: this.dir, head: await this.head(), commits: [], skipped: true }
    }
    const before = (await this.head()).sha
    try {
      await this.exec(this.dir, ['fetch', '--quiet', 'origin', 'main'], this.env)
      await this.exec(this.dir, ['reset', '--quiet', '--hard', 'origin/main'])
      await this.exec(this.dir, ['clean', '--quiet', '-fd'])
    } catch (err) {
      const line = firstLine(err, this.url)
      this.log(`codebase: sync failed: ${line}`)
      const failed = new CodebaseError('git_failed', line)
      this.failed = { at: Date.now(), err: failed }
      throw failed
    }
    this.failed = null
    this.lastSyncAt = Date.now()
    const head = await this.head()
    let commits: string[] = []
    if (head.sha !== before) {
      const log = await this.exec(this.dir, [
        'log',
        `--max-count=${COMMITS_MAX}`,
        '--format=%h %ad %s',
        '--date=short',
        `${before}..${head.sha}`,
      ])
      commits = log.split('\n').filter(Boolean)
      this.log(`codebase: ${before.slice(0, 7)} -> ${head.sha.slice(0, 7)}, ${commits.length} new commit(s)`)
    }
    return { dir: this.dir, head, commits, skipped: false }
  }
}

export function formatSync(r: SyncResult, repoName: string): string {
  const lines = [
    `${repoName} mirror at ${r.dir} (read-only; grep and read it, never edit, install or build).`,
    `HEAD ${r.head.sha.slice(0, 7)} ${r.head.date} ${r.head.subject}`,
  ]
  if (r.skipped) lines.push('Synced a moment ago, not fetched again. For a newer commit, call this tool again after 30 seconds.')
  else if (r.commits.length === 0) lines.push('Already up to date with origin/main.')
  else {
    lines.push(`${r.commits.length}${r.commits.length >= COMMITS_MAX ? '+' : ''} new commit(s) since the last sync:`)
    for (const c of r.commits) lines.push(`- ${c}`)
  }
  return lines.join('\n')
}

let mirror: CodeMirror | null = null

/** Creates the process-wide mirror; main.ts calls it once at startup. Null with no repository (CODE_REPO_URL). */
export function configureCodebase(cfg: Config, log: (msg: string) => void): CodeMirror | null {
  mirror = cfg.codeRepoUrl ? new CodeMirror(cfg.codeRepoDir, cfg.codeRepoUrl, { log }) : null
  return mirror
}

export const codebase = (): CodeMirror | null => mirror

export const CODEBASE_TOOL_NAME = 'sync_codebase'

/**
 * The repository's name, from the path of its URL only: `https://host/org/App.git` -> `App`, and git's short form
 * `git@host:org/App.git` -> `App`. A login in the URL, a query and a fragment never reach it, so the name is safe to
 * show. '' when the URL does not parse.
 */
export function codeRepoName(url: string): string {
  let path: string
  try {
    path = new URL(url).pathname
  } catch {
    const short = /^[\w.-]+@[\w.-]+:([^:@?#\s]+)$/.exec(url)
    if (!short?.[1] || short[1].split('/').some((part) => part === '..' || part === '.')) return ''
    path = short[1]
  }
  return basename(path.replace(/\/+$/, '')).replace(/\.git$/, '')
}
const description = (repo: string): string =>
  `Pull the latest main of the product's code repository (${repo}) into its read-only mirror on this computer and return the mirror path, the HEAD commit and the commits that arrived. Use before reading the app's code when the question is about recent changes, or when a file you expect is missing. Reading the mirror needs no sync: the service fast-forwards it when a conversation starts.`

type CallToolResult = Awaited<ReturnType<SdkMcpToolDefinition['handler']>>

export async function runCodebaseTool(m: CodeMirror | null = mirror): Promise<CallToolResult> {
  if (!m)
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: 'The codebase mirror is turned off on this service (no repository in CODE_REPO_URL).',
        },
      ],
    }
  try {
    return { content: [{ type: 'text', text: formatSync(await m.sync({ force: true }), codeRepoName(m.url)) }] }
  } catch (err) {
    const code = err instanceof CodebaseError ? err.code : 'git_failed'
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: `Codebase sync failed (${code}): ${redactUrlCredentials((err as Error)?.message ?? String(err), m.url)}. The next try is after 30 seconds.`,
        },
      ],
    }
  }
}

export const codebaseTool = () =>
  tool(CODEBASE_TOOL_NAME, description(mirror ? codeRepoName(mirror.url) : 'none: the mirror is off'), {}, () => runCodebaseTool())
