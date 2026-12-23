// web_fetch in the cloud (ZERNIO-5033): the Worker reads a public page for a chat; the sandbox never reaches the Internet.
// The address rules, the text and the answer are the agent service's own (apps/server/src/web-page.ts), so both modes
// fetch the same pages the same way. Before each request, also each redirect (5 at most), the host's addresses are read
// over DNS over HTTPS (A and AAAA) and the request is refused when one of them is private (web-page.ts isPrivateIp). An
// IP address in the URL is checked as it is. Then the Worker's `fetch` makes the request, with no cookie, no credential
// and a fixed user agent, 10 s in all, and at most 2 MB of the answer is read.
//
// What this cannot do: pin the address. `fetch` looks the name up again, so a name whose answer changes between the
// check and the request (DNS rebinding) is not caught here. The Worker's requests leave from Cloudflare's network, which
// has no route to Madison's or anyone's private network, so such a name reaches only another public address.

import {
  readPage,
  TEXT_TYPE,
  WEB_ACCEPT,
  WEB_FETCH_MAX_BYTES,
  WEB_FETCH_MAX_REDIRECTS,
  WEB_FETCH_TIMEOUT_MS,
  WEB_USER_AGENT,
  type WebPage,
  isPrivateIp,
  webUrl,
} from '../../../apps/server/src/web-page.ts';

/** The addresses of a name (A and AAAA); none when it has none. */
export type Resolve = (hostname: string, signal: AbortSignal) => Promise<string[]>;

/** Why a fetch failed, for the model: short and in fixed words (never a server's own text). */
export class WebFetchError extends Error {
  override name = 'WebFetchError';
}

const DOH = 'https://cloudflare-dns.com/dns-query';
const A = 1;
const AAAA = 28;

/** A name's A and AAAA records from Cloudflare's DNS over HTTPS (JSON). A name that does not exist has none. */
export function dohResolve(fetchFn: typeof fetch): Resolve {
  return async (hostname, signal) => {
    const read = async (type: 'A' | 'AAAA', code: number): Promise<string[]> => {
      const res = await fetchFn(`${DOH}?name=${encodeURIComponent(hostname)}&type=${type}`, {
        headers: { accept: 'application/dns-json' },
        signal,
      });
      if (!res.ok) throw new WebFetchError('The name could not be looked up.');
      const body = (await res.json()) as { Status?: number; Answer?: { type?: number; data?: string }[] };
      if (body.Status !== 0) return [];
      return (body.Answer ?? []).filter((a) => a.type === code && typeof a.data === 'string').map((a) => a.data!);
    };
    const [v4, v6] = await Promise.all([read('A', A), read('AAAA', AAAA)]);
    return [...v4, ...v6];
  };
}

/** Reads at most `max` bytes of a body, then cancels the rest. */
async function readCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < max) {
      const { done, value } = await reader.read();
      if (done) break;
      const take = value.subarray(0, max - size);
      chunks.push(take);
      size += take.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export type WorkerFetchDeps = {
  fetch: typeof fetch;
  resolve?: Resolve;
  timeoutMs?: number;
  /** Why the host of a redirect is not opened; null when it may be. The caller asks for the first host itself. */
  refusal?: (host: string) => Promise<string | null>;
};

/** Fetches a public page as web-page.ts describes it; throws WebFetchError with a short reason. */
export async function fetchPublicPage(raw: unknown, deps: WorkerFetchDeps): Promise<WebPage> {
  const signal = AbortSignal.timeout(deps.timeoutMs ?? WEB_FETCH_TIMEOUT_MS);
  // Called with no `this`: the Workers runtime refuses its own fetch as a method of `deps` ("Illegal invocation"). Node does not.
  const get = deps.fetch;
  const resolve = deps.resolve ?? dohResolve(get);
  const late = (err: unknown): never => {
    if (err instanceof WebFetchError) throw err;
    throw new WebFetchError(signal.aborted ? 'The page took too long.' : 'The page could not be fetched: a network error.');
  };
  let next = webUrl(raw);
  for (let hop = 0; ; hop++) {
    // A redirect's target is the server's choice: its address is not named.
    if ('error' in next)
      throw new WebFetchError(hop === 0 ? next.error : `The page redirects to an address that is not fetched. ${next.error}`);
    const url = next.url;
    const host = url.hostname;
    const refused = hop > 0 && deps.refusal ? await deps.refusal(host) : null;
    if (refused !== null) throw new WebFetchError(refused);
    if (!host.startsWith('[') && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
      const addresses = await resolve(host, signal).catch(late);
      if (addresses.length === 0) throw new WebFetchError('The page could not be fetched: the name is not known.');
      if (addresses.some(isPrivateIp))
        throw new WebFetchError('The page could not be fetched: the name points to this computer or a private network.');
    }
    const res = await get(url.href, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'user-agent': WEB_USER_AGENT, accept: WEB_ACCEPT },
      signal,
    }).catch(late);
    const status = res.status;
    const location = res.headers.get('location');
    if (status >= 300 && status < 400 && location) {
      await res.body?.cancel().catch(() => {});
      if (hop >= WEB_FETCH_MAX_REDIRECTS) throw new WebFetchError(`The page redirects more than ${WEB_FETCH_MAX_REDIRECTS} times.`);
      next = webUrl(location, url.href);
      continue;
    }
    const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (status >= 400) {
      await res.body?.cancel().catch(() => {});
      return { url: url.href, status, type, title: '', text: '', links: [], bytes: 0 };
    }
    if (!TEXT_TYPE.test(type)) {
      await res.body?.cancel().catch(() => {});
      throw new WebFetchError('The page is not text.');
    }
    const bytes = await readCapped(res.body, WEB_FETCH_MAX_BYTES).catch(late);
    return readPage(url.href, status, type, new TextDecoder('utf-8').decode(bytes), bytes.length);
  }
}
