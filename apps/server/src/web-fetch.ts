// web_fetch on a self-hosted Madison (ZERNIO-5033): a chat's read of any public web page, for every agent program (Claude
// Code in-process, Codex and Gemini through the MCP proxy), run by this service. The address rules, the text and the
// answer are shared with the cloud Worker (web-page.ts); the connection is made here with job-fetch.ts's checked lookup,
// so a name that points to this computer or a private network is refused as the socket connects, also on each redirect
// and also when the name changes its address between two lookups. No cookie, no credential and no header of Madison's
// goes out. A job does not get this tool: jobs fetch no pages.

import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { checkedLookup, type FetchOptions, fetchFailure, getOnce, isPrivateAddress, systemResolve } from './job-fetch.ts'
import type { ToolDefinition } from './madison-mcp.ts'
import {
  isPrivateIp,
  pageForModel,
  readPage,
  TEXT_TYPE,
  WEB_FETCH_DESCRIPTION,
  WEB_FETCH_MAX_BYTES,
  WEB_FETCH_MAX_REDIRECTS,
  WEB_FETCH_TIMEOUT_MS,
  WEB_FETCH_TOOL,
  WEB_USER_AGENT,
  type WebPage,
  webFetchLogLine,
  webUrl,
} from './web-page.ts'

/** The fetches of one install per UTC day: the hosted default (`webFetchesPerDay` of packages/core/limits/policy.ts). */
const SELF_HOSTED_FETCHES_PER_DAY = 200

/**
 * The install's daily count, in memory: a self-hosted Madison is one company. A restart starts the day's count again,
 * which is fine for a cap that only keeps a runaway chat from fetching without end.
 */
export class WebFetchMeter {
  private day = ''
  private used = 0
  private readonly cap: number
  private readonly now: () => number
  constructor(cap = SELF_HOSTED_FETCHES_PER_DAY, now: () => number = Date.now) {
    this.cap = cap
    this.now = now
  }

  /** Counts one fetch when the day has one left; false when the cap is reached. */
  take(): boolean {
    const day = new Date(this.now()).toISOString().slice(0, 10)
    if (day !== this.day) {
      this.day = day
      this.used = 0
    }
    if (this.used >= this.cap) return false
    this.used++
    return true
  }
}

/** The one meter of the process: every chat of the install counts against it. */
const installMeter = new WebFetchMeter()

/** Why a fetch failed, for the model: short and in fixed words. */
class WebFetchError extends Error {
  override name = 'WebFetchError'
}

/**
 * Fetches a public page: each address checked by web-page.ts's rules and, as the socket connects, by its addresses
 * (job-fetch.ts), each redirect checked again (5 at most), 10 s in all, 2 MB read, text types only. A status of 400 or
 * more comes back with no text.
 */
export async function fetchWebPage(
  raw: unknown,
  opts: FetchOptions & { refusal?: (host: string) => string | null } = {},
): Promise<WebPage> {
  // Both lists: web-page.ts's also refuses Teredo (2001::/32), which job-fetch.ts lets through.
  const lookup = checkedLookup(
    opts.resolve ?? systemResolve,
    opts.isPrivate ?? ((address) => isPrivateIp(address) || isPrivateAddress(address)),
  )
  const signal = AbortSignal.any([AbortSignal.timeout(opts.timeoutMs ?? WEB_FETCH_TIMEOUT_MS), ...(opts.signal ? [opts.signal] : [])])
  let next = webUrl(raw)
  for (let hop = 0; ; hop++) {
    // A redirect's target is the server's choice: its address is not named.
    if ('error' in next)
      throw new WebFetchError(hop === 0 ? next.error : `The page redirects to an address that is not fetched. ${next.error}`)
    const url = next.url
    const refused = opts.refusal?.(url.hostname) ?? null
    if (refused !== null) throw new WebFetchError(refused)
    let got: { res: IncomingMessage; body: Buffer }
    try {
      got = await getOnce(url, lookup, signal, opts.connectPort, true, { userAgent: WEB_USER_AGENT, maxBytes: WEB_FETCH_MAX_BYTES })
    } catch (err) {
      throw new WebFetchError(signal.aborted ? 'The page took too long.' : `The page could not be fetched: ${fetchFailure(err)}.`)
    }
    const { res, body } = got
    const status = res.statusCode ?? 0
    const location = res.headers.location
    if (status >= 300 && status < 400 && location) {
      res.destroy()
      if (hop >= WEB_FETCH_MAX_REDIRECTS) throw new WebFetchError(`The page redirects more than ${WEB_FETCH_MAX_REDIRECTS} times.`)
      next = webUrl(location, url.href)
      continue
    }
    const type = String(res.headers['content-type'] ?? '')
      .split(';')[0]!
      .trim()
      .toLowerCase()
    if (status >= 400) return { url: url.href, status, type, title: '', text: '', links: [], bytes: body.length }
    if (!TEXT_TYPE.test(type)) throw new WebFetchError('The page is not text.')
    return readPage(url.href, status, type, body.toString('utf8'), body.length)
  }
}

type Result = Awaited<ReturnType<ToolDefinition['handler']>>
const fail = (t: string): Result => ({ isError: true, content: [{ type: 'text', text: t }] })

/**
 * One call of the tool: the day's cap, the fetch, the answer for the model, and one log line (host and path, status and
 * bytes; never the query or the page's text). `who` names the chat in the log.
 */
export async function webFetchCall(
  who: string,
  url: unknown,
  deps: {
    meter?: WebFetchMeter
    log?: (line: string) => void
    fetchOptions?: FetchOptions
    refusal?: (host: string) => string | null
  } = {},
): Promise<Result> {
  const log = deps.log ?? (() => {})
  const checked = webUrl(url)
  if ('error' in checked) {
    log(webFetchLogLine(who, url, 'refused'))
    return fail(checked.error)
  }
  const refused = deps.refusal?.(checked.url.hostname) ?? null
  if (refused !== null) {
    log(webFetchLogLine(who, url, 'refused'))
    return fail(refused)
  }
  if (!(deps.meter ?? installMeter).take()) {
    log(webFetchLogLine(who, url, 'capped'))
    return fail(`Madison has read ${SELF_HOSTED_FETCHES_PER_DAY} web pages today, its limit per day. Try again after 00:00 UTC.`)
  }
  try {
    const page = await fetchWebPage(url, { ...deps.fetchOptions, refusal: deps.refusal })
    log(webFetchLogLine(who, page.url, page.status, page.bytes))
    if (page.status >= 400) return fail(`The page answered ${page.status}.`)
    return { content: [{ type: 'text', text: pageForModel(page) }] }
  } catch (err) {
    log(webFetchLogLine(who, url, 'failed'))
    return fail(err instanceof WebFetchError ? err.message : 'The page could not be fetched.')
  }
}

/** The tool on the madison server of a chat. `who`: the chat, for the log. `refusal`: why the chat's turn does not open pages of a host. */
export function webFetchTool(
  who: string = randomUUID(),
  log?: (line: string) => void,
  refusal?: (host: string) => string | null,
): ToolDefinition {
  return tool(
    WEB_FETCH_TOOL,
    WEB_FETCH_DESCRIPTION,
    { url: z.string().max(2048).describe('A full http(s) address, such as https://example.com/about') },
    async ({ url }) => webFetchCall(`chat ${who}`, url, { log, refusal }),
    { annotations: { readOnlyHint: true, openWorldHint: true } },
  ) as unknown as ToolDefinition
}
