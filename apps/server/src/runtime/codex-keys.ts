// The OpenAI API key and the custom endpoint key that a person typed in the web app (docs/user/model-providers.md), for the Codex
// runtime. The web app keeps them sealed and gives them over the callback route (`api/internal/madison/provider-key/<name>`),
// as it gives the Anthropic key (anthropic-key.ts). They stay in this process's memory: never in a file, a log or
// `process.env`. A key goes to one place only: the environment of the Codex app-server (runtime/codex.ts).
//
// Which login Codex starts with (`codexAccess`), in this order:
// - OPENAI_API_KEY in the settings (`.env`): that key, at OPENAI_BASE_URL when it is set. The typed keys are not asked for.
// - A custom endpoint (OPENAI_BASE_URL, else the endpoint chosen in the page): the typed endpoint key, and only when it was
//   stored for that same address. Never the OpenAI key: it must not go to another address. With no key for it, Codex still
//   goes to that endpoint, with no key, so each turn fails until one is typed: a person who chose a gateway never has
//   their chats sent to OpenAI on the ChatGPT login.
// - Else the typed OpenAI key, at OpenAI's own address.
// - Else the ChatGPT login of `codex login` in Madison's CODEX_HOME.

import { createHash } from 'node:crypto'
import type { CallbackTarget } from '../config.ts'
import { StoredSecret } from '../zernio-key.ts'
import type { CodexLogin } from './codex-config.ts'

/** The forms the web app takes (KEY_PATTERNS in packages/core/madison/providers/providers.ts, which this service cannot import). */
const OPENAI_KEY = /^sk-[A-Za-z0-9_-]{20,400}$/
const ENDPOINT_KEY = /^[\x21-\x7e]{20,500}$/
const ENDPOINT_URL_MAX = 2048

export type StoredEndpoint = { key: string; url: string }
export type StoredCodexKeys = { openai: string | null; endpoint: StoredEndpoint | null }
export type CodexAccess = { login: CodexLogin; apiKey: string | null; source: 'settings' | 'app' | null }

const set = (value: string | undefined): string | null => value?.trim() || null
/** Two endpoint addresses are the same with or without a slash at the end. */
const sameUrl = (a: string, b: string): boolean => a.replace(/\/+$/, '') === b.replace(/\/+$/, '')

/** The login Codex starts with, in the order above. `chosenEndpoint`: the custom endpoint chosen in the page, or null. */
export function codexAccess(env: NodeJS.ProcessEnv, stored: StoredCodexKeys, chosenEndpoint: string | null): CodexAccess {
  const envKey = set(env.OPENAI_API_KEY)
  const envUrl = set(env.OPENAI_BASE_URL)
  if (envKey) return { login: { kind: 'apiKey', baseUrl: envUrl }, apiKey: envKey, source: 'settings' }
  const endpoint = envUrl ?? chosenEndpoint
  if (endpoint) {
    const typed = stored.endpoint
    if (typed && sameUrl(typed.url, endpoint)) return { login: { kind: 'apiKey', baseUrl: typed.url }, apiKey: typed.key, source: 'app' }
    return { login: { kind: 'apiKey', baseUrl: endpoint }, apiKey: null, source: null }
  }
  if (stored.openai) return { login: { kind: 'apiKey', baseUrl: null }, apiKey: stored.openai, source: 'app' }
  return { login: { kind: 'chatgpt' }, apiKey: null, source: null }
}

/** An id of an access that changes when its login, its address or its key does: a digest, never the key. */
export function accessDigest(access: CodexAccess): string {
  return createHash('sha256')
    .update(JSON.stringify({ login: access.login, key: access.apiKey ?? '' }))
    .digest('hex')
}

/** The endpoint answer (`{ key, url }`) as one string, checked; null when the web app has none. */
function readEndpoint(body: Record<string, unknown>): string | null {
  const { key, url } = body
  if (key === null || key === undefined) return null
  if (typeof key !== 'string' || !ENDPOINT_KEY.test(key)) throw new Error('answered in an unknown form')
  if (typeof url !== 'string' || url.length > ENDPOINT_URL_MAX || !url.startsWith('https://'))
    throw new Error('answered in an unknown form')
  try {
    new URL(url)
  } catch {
    throw new Error('answered in an unknown form')
  }
  return JSON.stringify({ key, url })
}

/** Asks the web app for the typed keys, and keeps them; `onChange` runs after one came, changed or went. */
export class CodexKeys {
  private openai: string | null = null
  private endpoint: StoredEndpoint | null = null
  private secrets: StoredSecret[]

  constructor(target: CallbackTarget, log: (msg: string) => void, onChange: () => void, fetchImpl?: typeof fetch) {
    this.secrets = [
      new StoredSecret({
        target,
        log,
        fetchImpl,
        route: 'provider-key/openai',
        field: 'key',
        label: 'openai key',
        notFoundIsNone: true,
        accept: OPENAI_KEY,
        use: (key) => {
          this.openai = key
          onChange()
        },
      }),
      new StoredSecret({
        target,
        log,
        fetchImpl,
        route: 'provider-key/endpoint',
        label: 'endpoint key',
        notFoundIsNone: true,
        read: readEndpoint,
        use: (value) => {
          this.endpoint = value === null ? null : (JSON.parse(value) as StoredEndpoint)
          onChange()
        },
      }),
    ]
  }

  /** Asks the web app again now (POST /model-choice/changed: a person typed or removed a key); false when one gave no answer. */
  async ask(): Promise<boolean> {
    return (await Promise.all(this.secrets.map((s) => s.ask()))).every(Boolean)
  }

  /** The first questions; resolves after them, or after `waitMs` when the web app takes longer. */
  async start(waitMs: number): Promise<void> {
    await Promise.all(this.secrets.map((s) => s.start(waitMs)))
  }

  stop(): void {
    for (const s of this.secrets) s.stop()
  }

  stored(): StoredCodexKeys {
    return { openai: this.openai, endpoint: this.endpoint }
  }
}

/**
 * The typed keys for a Codex install, or null where none is asked for: OPENAI_API_KEY in the settings wins, and an install
 * with no web app to ask has none.
 */
export function storedCodexKeys(
  env: NodeJS.ProcessEnv,
  target: CallbackTarget | null,
  log: (msg: string) => void,
  onChange: () => void,
): CodexKeys | null {
  if (set(env.OPENAI_API_KEY) || !target) return null
  return new CodexKeys(target, log, onChange)
}
