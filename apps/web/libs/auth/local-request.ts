import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';

import { NOT_LOCAL, OPEN_TO_NETWORK } from './sign-in-errors';

// Local sign-in has no password, so it must never answer another machine. Two checks, because neither is enough:
// the request's headers (a browser sends the true Host, which stops a tunnel, a proxy and DNS rebinding), and the port
// itself (another machine can send `Host: localhost`, but not to a server that listens on loopback only).

const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
/** Private addresses (RFC 1918 and fc00::/7), also as IPv4 in IPv6: what a container sees as the sender of a request from its own computer. */
const PRIVATE_ADDRESS = /^(?:::ffff:)?(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}$|^f[cd][0-9a-f]{2}:[0-9a-f:]+$/i;
const CONNECT_TIMEOUT_MS = 2000;

/**
 * `MADISON_LOCAL_PUBLISHED=loopback`: the web app runs in a container, and the port is published on 127.0.0.1 only. Only
 * compose.yaml sets it, next to the line that publishes the port. In a container the app must listen on every address,
 * and it cannot see where its port is published, so there this word replaces the check of the port.
 */
function isPublishedOnLoopback(env: Record<string, string | undefined> = process.env): boolean {
  return env.MADISON_LOCAL_PUBLISHED === 'loopback';
}

export function isLoopbackHost(host: string | null | undefined): boolean {
  return typeof host === 'string' && LOOPBACK_HOST.test(host);
}

/**
 * Whether the page is open at the port that this Madison listens on (compose.yaml publishes the same number), and not at `[::1]`, where it
 * does not listen. Zernio sends the code of a login to the address of the page: at any other port another program could wait for it.
 */
export function isOwnAddress(host: string, port = process.env.PORT): boolean {
  const [, name, given = '80'] = /^(localhost|127\.0\.0\.1)(?::(\d{1,5}))?$/i.exec(host) ?? [];
  return name !== undefined && Number(given) === Number(port);
}

/** Where this Madison answers, for a person who opened it at another address. */
export const localAddress = (port = process.env.PORT): string => `http://127.0.0.1:${/^\d{1,5}$/.test(port ?? '') ? port : '3000'}`;

function isLocalSender(address: string, container: boolean): boolean {
  return LOOPBACK_ADDRESSES.has(address) || (container && PRIVATE_ADDRESS.test(address));
}

function originHost(origin: string): string | null {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
}

/**
 * Whether the headers are those of a page of this Madison, opened on this computer. Next fills `x-forwarded-host` and
 * `x-forwarded-for` from the request when no proxy did. Another site on this computer (another port) has another Origin.
 * `container`: the sender may be a private address, because Docker passes the request on from the container's network.
 */
export function hasLoopbackHeaders(headers: Headers, container = false): boolean {
  const host = headers.get('host');
  if (!isLoopbackHost(host)) return false;
  const forwardedHost = headers.get('x-forwarded-host');
  if (forwardedHost !== null && !isLoopbackHost(forwardedHost)) return false;
  const forwardedFor = headers.get('x-forwarded-for');
  if (forwardedFor !== null && !forwardedFor.split(',').every((address) => isLocalSender(address.trim(), container))) return false;
  const origin = headers.get('origin');
  return origin === null || originHost(origin) === host!.toLowerCase();
}

/** This computer's addresses that other machines can reach. A link-local IPv6 address needs its interface. */
function networkAddresses(): string[] {
  return Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
    (addresses ?? [])
      .filter((address) => !address.internal)
      .map(({ address }) => (address.startsWith('fe80:') ? `${address}%${name}` : address)),
  );
}

export type PortState = 'open' | 'closed' | 'unknown';

/** Only a refused connection is `closed`. A timeout or another error proves nothing: this process may just be busy. */
function probe(host: string, port: number): Promise<PortState> {
  return new Promise((resolve) => {
    const socket = connect({ host, port, timeout: CONNECT_TIMEOUT_MS });
    const done = (state: PortState) => {
      socket.destroy();
      resolve(state);
    };
    socket.once('connect', () => done('open'));
    socket.once('timeout', () => done('unknown'));
    socket.once('error', (error: NodeJS.ErrnoException) => done(error.code === 'ECONNREFUSED' ? 'closed' : 'unknown'));
  });
}

let closedKey: string | undefined;

/**
 * Whether the port answers on an address other machines can reach: `next start` listens on every address unless it gets
 * `-H 127.0.0.1`. A clear no holds until the addresses change (a new network). An unclear answer counts as yes, and after
 * a yes the next request asks again. Without a known port the answer is yes.
 */
export async function isReachableFromNetwork(port = process.env.PORT, addresses = networkAddresses(), ask = probe): Promise<boolean> {
  const number = Number(port);
  if (!Number.isInteger(number) || number <= 0) return true;
  const key = `${number} ${addresses.join(' ')}`;
  if (closedKey === key) return false;
  const states = await Promise.all(addresses.map((address) => ask(address, number)));
  addresses.forEach((address, index) => {
    if (states[index] !== 'closed')
      console.warn(
        `Local login is off: port ${number} on ${address} is ${states[index] === 'open' ? 'open' : 'not clearly closed'}. Start Madison with -H 127.0.0.1.`,
      );
  });
  if (states.some((state) => state !== 'closed')) return true;
  closedKey = key;
  return false;
}

/** Why local sign-in refuses this request, as a sign-in error code, or null when it comes from this computer. */
export async function localRefusal(headers: Headers): Promise<typeof NOT_LOCAL | typeof OPEN_TO_NETWORK | null> {
  const container = isPublishedOnLoopback();
  if (!hasLoopbackHeaders(headers, container)) return NOT_LOCAL;
  if (container) return null;
  return (await isReachableFromNetwork()) ? OPEN_TO_NETWORK : null;
}
