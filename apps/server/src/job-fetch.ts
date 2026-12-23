// The connection a page fetch of this service makes (web-fetch.ts, a chat's web_fetch): the address is checked as the
// connection is made, so a name that points to this computer or a private network is refused, also on a redirect and also
// when the name changes its address between two lookups. No cookie, no credential and no header of Madison's goes out.

import { lookup as dnsLookup, type LookupAddress, type LookupAllOptions } from 'node:dns'
import { type IncomingMessage, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP, type LookupFunction } from 'node:net'
export { htmlText, typeLabel } from './web-page.ts'

/** The most bytes of a page that are read; the text given back is cut again by the caller. */
export const FETCH_MAX_BYTES = 2 * 1024 * 1024

/**
 * Addresses that no endpoint of the internet has: this computer, its networks, and the ones of no one. A copy of
 * `isPrivateAddress` in packages/core/madison/setup/change-provider.ts, which this service cannot import; a test keeps the
 * two lists the same.
 */
const PRIVATE = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  PRIVATE.addSubnet(network, prefix, 'ipv4')
for (const [network, prefix] of [
  ['::', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const)
  PRIVATE.addSubnet(network, prefix, 'ipv6')

/** Whether an address is one of this computer or of a private network. An IPv4 address in IPv6 (::ffff:10.0.0.1) is its IPv4 one. */
export function isPrivateAddress(address: string): boolean {
  const mapped = /^::(?:ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address)?.[1]
  if (mapped) return isIP(mapped) !== 4 || PRIVATE.check(mapped, 'ipv4')
  const kind = isIP(address)
  if (kind === 4) return PRIVATE.check(address, 'ipv4')
  if (kind === 6) return /^::ffff:/i.test(address) || PRIVATE.check(address, 'ipv6')
  return true
}

/** All the addresses of a name, as `dns.lookup` with `all` gives them. */
export type ResolveAll = (hostname: string) => Promise<LookupAddress[]>

export const systemResolve: ResolveAll = (hostname) =>
  new Promise((resolve, reject) =>
    dnsLookup(hostname, { all: true, verbatim: true } satisfies LookupAllOptions, (err, addresses) =>
      err ? reject(err) : resolve(addresses),
    ),
  )

/**
 * The `lookup` of the connection: the name's addresses, refused when one of them is private. The socket connects to an
 * address this lookup gave, so no later lookup can change it.
 */
export function checkedLookup(resolve: ResolveAll, isPrivate: (address: string) => boolean): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname).then(
      (addresses) => {
        const family = options.family === 4 || options.family === 6 ? options.family : 0
        const usable = addresses.filter((a) => family === 0 || a.family === family)
        if (addresses.length === 0 || usable.length === 0) return callback(new Error('the name has no address'), '', 0)
        if (addresses.some((a) => isPrivate(a.address)))
          return callback(new Error('the name points to this computer or a private network'), '', 0)
        if (options.all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, usable)
        callback(null, usable[0]!.address, usable[0]!.family)
      },
      (err: Error) => callback(err as NodeJS.ErrnoException, '', 0),
    )
  }
}

/** One GET, with its status, type and at most `maxBytes` of its body (FETCH_MAX_BYTES); a redirect is not followed here. */
export function getOnce(
  url: URL,
  lookup: LookupFunction,
  signal: AbortSignal,
  port: number | undefined,
  plainHttp: boolean,
  { userAgent = 'Madison-job-fetch/1', maxBytes = FETCH_MAX_BYTES }: { userAgent?: string; maxBytes?: number } = {},
): Promise<{ res: IncomingMessage; body: Buffer }> {
  // No plain http request leaves unless the caller allows it.
  if (url.protocol !== 'https:' && !(plainHttp && url.protocol === 'http:'))
    return Promise.reject(new Error(`${url.protocol} is not fetched: https only`))
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: 'GET',
        ...(port === undefined ? {} : { port }),
        // A fresh connection for each request: its lookup is the checked one, never one of a pooled socket.
        agent: false,
        lookup,
        signal,
        headers: {
          'user-agent': userAgent,
          accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1',
          'accept-encoding': 'identity',
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (chunk: Buffer) => {
          if (size >= maxBytes) return
          chunks.push(chunk)
          size += chunk.length
          if (size >= maxBytes) res.destroy()
        })
        const done = () => resolve({ res, body: Buffer.concat(chunks).subarray(0, maxBytes) })
        res.on('end', done)
        res.on('close', done)
        res.on('error', (err) => (size >= maxBytes ? done() : reject(err)))
      },
    )
    req.on('error', reject)
    req.end()
  })
}

/** For tests only: a fake name service, an address check, and the port a local server listens on. Never from a tool's input. */
export type FetchOptions = {
  resolve?: ResolveAll
  isPrivate?: (address: string) => boolean
  connectPort?: number
  timeoutMs?: number
  signal?: AbortSignal
  /** Tests only: keep http as it is (the local server speaks plain http). Else http is fetched as https. */
  plainHttp?: boolean
}

/**
 * Why a fetch failed, in fixed words. An error of Node can carry text a server chose (a certificate's names), and the line
 * is outside the frame; an error of this file's own (no code) is ours.
 */
export function fetchFailure(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | null)?.code
  if (typeof code !== 'string') return String((err as Error | null)?.message ?? err).split('\n')[0]!
  if (/CERT|TLS|SSL|^UNABLE_TO_|^INVALID_(?:CA|PURPOSE)$|PATH_LENGTH|HOSTNAME_MISMATCH|^EPROTO$/.test(code))
    return "the site's certificate is not valid for it"
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'the name is not known'
  if (code === 'ECONNREFUSED') return 'the connection was refused'
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'ECONNABORTED') return 'the connection was closed'
  if (code === 'ETIMEDOUT') return 'the site did not answer'
  return 'a network error'
}
