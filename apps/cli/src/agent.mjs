// What an agent does in place of the browser: gives the secrets from a file or the environment, and signs in with the Zernio key
// the way the sign-in page does (POST /api/auth/sign-in/local), which makes the owner at the first start. Nothing here prints a secret.

import { readFileSync, statSync } from 'node:fs'
import { COMMAND } from './command.mjs'

const SHAPE = /^\S{8,400}$/

/** A secret from a file: one line, trimmed. Throws a plain message (never the secret) when the file is not right. */
export function secretFromFile(path, what) {
  let text
  try {
    if (!statSync(path).isFile()) throw new Error('not a file')
    text = readFileSync(path, 'utf8')
  } catch {
    throw new Error(`The file of ${what} cannot be read: ${path}`)
  }
  const value = text.trim()
  if (!SHAPE.test(value)) throw new Error(`The file of ${what} must hold one value, with no spaces: ${path}`)
  return value
}

/**
 * The rule of packages/errors/src/anthropic-key.ts, which this package cannot import (scripts/anthropic-key.test.mjs compares them):
 * every kind of Anthropic key, but not the token of `claude setup-token` (sk-ant-oat) or an Admin API key (sk-ant-admin).
 */
const ANTHROPIC_KEY = /^sk-ant-(?!oat|admin)[A-Za-z0-9_-]{13,603}$/
/** Why a value is not one, as api_key_problem of scripts/setup says it. */
function anthropicKeyProblem(value) {
  if (value.startsWith('sk-ant-oat')) return 'It is the token of a Claude subscription, not an API key'
  if (value.startsWith('sk-ant-admin'))
    return 'It is an Admin API key, which cannot call Claude. Make an API key in the Anthropic Console, under API keys'
  return 'A key starts with sk-ant-, and has no spaces'
}

/** The secrets of an agent run: a file wins over the environment. Null for one that is not given. */
export function readSecrets(opts, env) {
  const fromEnv = (name) => (env[name]?.trim() ? env[name].trim() : null)
  const zernioKey = opts.zernioKeyFile ? secretFromFile(opts.zernioKeyFile, 'the Zernio key') : fromEnv('ZERNIO_API_KEY')
  // A Claude login given in a file is the choice: then neither Claude value of the environment counts, which may be a key of other work.
  const claudeFile = Boolean(opts.claudeApiKeyFile || opts.claudeTokenFile)
  const claudeApiKey = opts.claudeApiKeyFile
    ? secretFromFile(opts.claudeApiKeyFile, 'the Anthropic API key')
    : claudeFile
      ? null
      : fromEnv('ANTHROPIC_API_KEY')
  const claudeToken = opts.claudeTokenFile
    ? secretFromFile(opts.claudeTokenFile, 'the Claude token')
    : claudeFile
      ? null
      : fromEnv('CLAUDE_CODE_OAUTH_TOKEN')
  // A key given on purpose that has another form stops here, before setup could fall back to a token.
  if (opts.claudeApiKeyFile && !ANTHROPIC_KEY.test(claudeApiKey))
    throw new Error(
      `The file of the Anthropic API key does not hold an Anthropic API key. ${anthropicKeyProblem(claudeApiKey)}: ${opts.claudeApiKeyFile}`,
    )
  const company = opts.company ?? fromEnv('MADISON_COMPANY_NAME')
  // A Claude value of the environment goes to setup as it is, as the provider keys do: setup knows the provider (also from .env,
  // which this program never reads), and leaves a value of the wrong form out with a note on codex or gemini, or stops on claude.
  // One given in a file was given on purpose: its form is checked here (secretFromFile).
  if (zernioKey && !SHAPE.test(zernioKey)) throw new Error('The Zernio key must be one value with no spaces.')
  return { zernioKey, claudeApiKey, claudeToken, company, ...readProviderSecrets(opts, env) }
}

/**
 * The model provider and its key (docs/user/model-providers.md), with --yes and with --terminal: a file wins over the environment, as
 * for the other secrets. Null for one that is not given. scripts/setup writes them in .env, and it decides which key of the
 * environment counts: only the one of the chosen provider, which it knows also from .env. A shell often exports OPENAI_API_KEY for
 * other work, so the form of a key of the environment is not checked here: setup checks the one it uses (GEMINI_API_KEY too, on
 * a Gemini install).
 */
export function readProviderSecrets(opts, env) {
  const fromEnv = (name) => (env[name]?.trim() ? env[name].trim() : null)
  const provider = opts.provider ?? fromEnv('MADISON_PROVIDER')
  const openaiKey = opts.openaiApiKeyFile ? secretFromFile(opts.openaiApiKeyFile, 'the OpenAI API key') : fromEnv('OPENAI_API_KEY')
  // The same rule as openai_key_ok of scripts/setup.
  if (opts.openaiApiKeyFile && !/^sk-[\w-]{20,}$/.test(openaiKey))
    throw new Error(
      `The file of the OpenAI API key does not hold an OpenAI API key. A key starts with sk-, and has no spaces: ${opts.openaiApiKeyFile}`,
    )
  return { provider, openaiKey, geminiKey: fromEnv('GEMINI_API_KEY') }
}

/** The variables that must not reach `docker compose` from this program: compose would put them in a container. */
const COMPOSE_SECRETS = [
  'ZERNIO_API_KEY',
  'ZERNIO_RULES_API_KEY',
  'ZERNIO_STAFF_API_KEY',
  'ANTHROPIC_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  // Not secrets all of them, but compose passes them to the agent, and a shell often has OPENAI_BASE_URL for other work.
  'OPENAI_BASE_URL',
  'CODEX_MODEL',
  'GEMINI_MODEL',
  'GOOGLE_GEMINI_BASE_URL',
]

/** An environment without the secrets that compose would pass on. */
export function withoutSecrets(env, keep = []) {
  const out = { ...env }
  for (const name of COMPOSE_SECRETS) if (!keep.includes(name)) delete out[name]
  return out
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Waits until the web app answers (a connection that is refused is not an answer yet). */
async function answers(get, url, { tries = 30, wait = sleep } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      await get(url, { signal: AbortSignal.timeout(5000) })
      return true
    } catch {
      await wait(1000)
    }
  }
  return false
}

/**
 * Signs in with the key. At the first start Madison checks it at Zernio, stores it sealed, and makes the owner; later it only
 * compares. Returns `{ ok: true, cookie }` or `{ ok: false, message }` (the message is the page's own text, with no key in it).
 */
export async function signIn({ fetch: get, url, key, wait = sleep, status = `${COMMAND} status` }) {
  if (!(await answers(get, url, { wait }))) return { ok: false, message: `Madison does not answer at ${url}. Run \`${status}\`.` }
  let res
  try {
    res = await get(`${url}/api/auth/sign-in/local`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key }),
      signal: AbortSignal.timeout(30_000),
    })
  } catch {
    return { ok: false, message: `Madison did not answer the login at ${url}.` }
  }
  if (!res.ok) {
    let message = ''
    try {
      message = String((await res.json()).message ?? '')
    } catch {
      // A body that is not JSON: only the status.
    }
    return {
      ok: false,
      message: `Madison did not take the Zernio key (${res.status}).${message ? ` ${message.slice(0, 300).split(key).join('')}` : ''}`,
    }
  }
  const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
  return { ok: true, cookie: cookies.map((c) => c.split(';')[0]).join('; ') }
}

/** What the set-up page knows: `GET /api/setup` with the session. Null when it cannot be read. */
export async function readSetup({ fetch: get, url, cookie }) {
  try {
    const res = await get(`${url}/api/setup`, { headers: { cookie }, signal: AbortSignal.timeout(30_000) })
    return res.ok ? await res.json() : null
  } catch {
    return null
  }
}

/** The biggest zip that an import takes (MAX_BRAIN_ZIP_BYTES of the web app). */
const MAX_BRAIN_ZIP_BYTES = 50 * 1024 * 1024

/** The message of a refusal of the web app (`{ error }` or `{ message }`), else its status. */
async function refusal(res) {
  try {
    const body = await res.json()
    const said = typeof body.error === 'string' ? body.error : typeof body.message === 'string' ? body.message : ''
    if (said) return said.slice(0, 300)
  } catch {
    // A body that is not JSON: only the status.
  }
  return `the web app answered ${res.status}`
}

/**
 * The zip of a brain into the company folder, as the Brain page's Import does it: a preview, then Merge with its token, through
 * the same route and the same checks. Merge keeps every file that the zip does not have. Returns the line to print; throws an
 * Error with a plain message when the zip is not taken.
 */
export async function importBrainZip({ fetch: get, url, cookie, path }) {
  let zip
  try {
    if (!statSync(path).isFile()) throw new Error('not a file')
    if (statSync(path).size > MAX_BRAIN_ZIP_BYTES) throw new Error(`The zip is bigger than 50 MB: ${path}`)
    zip = readFileSync(path)
  } catch (err) {
    throw new Error(err.message.startsWith('The zip') ? err.message : `The zip of the brain cannot be read: ${path}`)
  }
  const post = (query) =>
    get(`${url}/api/brain/import?${new URLSearchParams(query)}`, {
      method: 'POST',
      // The import is a change of the set-up: it must come from Madison's own address.
      headers: { cookie, origin: url, 'content-type': 'application/zip' },
      body: zip,
      signal: AbortSignal.timeout(300_000),
    })
  const preview = await post({ mode: 'preview' })
  if (!preview.ok) throw new Error(`The brain was not imported: ${await refusal(preview)}`)
  const { preview: plan } = await preview.json()
  if (plan.mergeConflict) throw new Error(`The brain was not imported: ${plan.mergeConflict}. Import it on the Brain page with Replace.`)
  const done = await post({ mode: 'merge', token: plan.token })
  if (!done.ok) throw new Error(`The brain was not imported: ${await refusal(done)}`)
  const { result } = await done.json()
  return result.commit
    ? `Brain: imported (${result.added} new, ${result.changed} changed). Undo it on the Brain page or with git in the company folder.`
    : 'Brain: nothing to import, the brain already has these files.'
}

/**
 * Starts the build of the brain from a website: Madison runs the company-brain skill in a chat, and the person publishes its
 * staged files there. Returns the line to print; throws an Error with a plain message when the web app refuses.
 */
export async function buildBrainFromWebsite({ fetch: get, url, cookie, website, brand }) {
  const res = await get(`${url}/api/setup/brain`, {
    method: 'POST',
    headers: { cookie, origin: url, 'content-type': 'application/json' },
    body: JSON.stringify({ brand, website }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!res.ok) throw new Error(`The brain is not being built: ${await refusal(res)}`)
  const { sessionId } = await res.json()
  // The older address: this command also runs on an older Madison, which has no other one, and a newer one leads on from it.
  return `Brain: Madison is building it in the chat ${url}/app/chat?conversation=${sessionId}. Read the staged files there and publish them.`
}

/**
 * Whether the brain is still the example of a new install (`starter` of `GET /api/brain`): only then does the Brain step change
 * it, as the set-up page does. Null when the web app does not say.
 */
export async function brainIsExample({ fetch: get, url, cookie }) {
  try {
    const res = await get(`${url}/api/brain`, { headers: { cookie }, signal: AbortSignal.timeout(30_000) })
    if (!res.ok) return null
    const { starter } = await res.json()
    return typeof starter === 'boolean' ? starter : null
  } catch {
    return null
  }
}

/** The brand as the set-up's route takes it (one line, at most 80 characters, no quote); a reason when it is not. */
export function brandProblem(brand) {
  const value = String(brand ?? '').trim()
  if (!value) return 'the brand is empty'
  if (value.length > 80) return 'the brand is longer than 80 characters'
  if (/[\p{Cc}\p{Cf}"`]/u.test(value)) return 'the brand cannot have quotes or control characters'
  return null
}

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,}|xn--[a-z0-9-]{2,})$/i

/**
 * A first look at the website, so that a typo does not cost a whole install: http(s) on a domain name, with no user, password
 * or space. The web app checks it again (apps/web/libs/utils/website-url.ts).
 */
export function websiteProblem(website) {
  const value = String(website ?? '').trim()
  if (!value || /[\s\\]/.test(value)) return 'it is not a web address'
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(value) && !/^https?:\/\//i.test(value)) return 'it is not an http or https address'
  try {
    const parsed = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`)
    if (parsed.username || parsed.password) return 'it has a user or a password in it'
    if (!HOSTNAME.test(parsed.hostname)) return 'it is not on a domain name, such as yourbrand.com'
  } catch {
    return 'it is not a web address'
  }
  return null
}

/**
 * Stores what an agent did on a step of the set-up page (`POST /api/setup/story`), so that the person who opens the page later goes
 * on from the next step. True when it is stored.
 */
export async function saveStep({ fetch: get, url, cookie, step, outcome }) {
  try {
    const res = await get(`${url}/api/setup/story`, {
      method: 'POST',
      // A change of the set-up: it must come from Madison's own address.
      headers: { cookie, origin: url, 'content-type': 'application/json' },
      body: JSON.stringify({ step, outcome }),
      signal: AbortSignal.timeout(60_000),
    })
    return res.ok
  } catch {
    return false
  }
}

/**
 * The Starter rules step, as the set-up page has it, on the explicit choice of the command line. `accept-all` accepts each
 * suggestion one by one, through the same route as the Accept button, which saves it in Zernio turned on; `skip` saves nothing.
 * Returns the line to print; throws an Error with a plain message when a step that was asked for is not done.
 */
export async function decideStarterRules({ fetch: get, url, cookie, choice, newId }) {
  if (choice === 'skip') {
    if (!(await saveStep({ fetch: get, url, cookie, step: 'rules', outcome: 'skipped' })))
      throw new Error('Starter rules: the choice was not saved. Run this again.')
    return 'Starter rules: skipped. The Rules page suggests them later.'
  }
  let list
  try {
    const res = await get(`${url}/api/rules/suggestions`, { headers: { cookie }, signal: AbortSignal.timeout(60_000) })
    if (!res.ok) throw new Error(await refusal(res))
    list = await res.json()
  } catch (err) {
    throw new Error(`Starter rules: the suggestions can't be read (${err.message}). Run this again.`)
  }
  const items = Array.isArray(list?.items) ? list.items : []
  // Nothing to suggest now: no ad account is chosen, Madison's own rules on it are not known yet, or each one was decided. The step
  // stays open for the page, or for a run of this again.
  if (items.length === 0)
    return "Starter rules: no suggestions now. They need a chosen ad account with Madison's own rules on it, and rules not decided before. Run this again later."
  if (list.canWrite === false) throw new Error(`Starter rules: not saved. ${list.readOnlyBecause ?? 'This key may not write rules.'}`)
  const failed = []
  // One by one, as the page does: each accept reads the ad account again.
  for (const { customerId, key, name } of items) {
    try {
      const res = await get(`${url}/api/rules/suggestions`, {
        method: 'POST',
        headers: { cookie, origin: url, 'content-type': 'application/json' },
        body: JSON.stringify({ customerId, key, decision: 'accept', requestId: newId() }),
        signal: AbortSignal.timeout(120_000),
      })
      if (!res.ok) failed.push(`${name}: ${await refusal(res)}`)
    } catch {
      failed.push(`${name}: no answer`)
    }
  }
  const saved = items.length - failed.length
  const count = `${saved} of ${items.length} starter ${items.length === 1 ? 'rule' : 'rules'} saved and turned on`
  if (failed.length > 0) throw new Error(`Starter rules: ${count}. ${failed.join('. ')}. Run this again for the rest.`)
  await saveStep({ fetch: get, url, cookie, step: 'rules', outcome: 'done' })
  return `Starter rules: ${count}. Change them on the Rules page.`
}
