import { createServer, type Server } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { hasLoopbackHeaders, isLoopbackHost, isReachableFromNetwork, localRefusal } from '../local-request';

describe('isLoopbackHost', () => {
  it.each(['localhost', 'localhost:3000', 'LOCALHOST:3000', '127.0.0.1', '127.0.0.1:3000', '[::1]', '[::1]:3000'])('accepts %s', (host) => {
    expect(isLoopbackHost(host)).toBe(true);
  });

  it.each([
    'madison.example.com',
    '192.168.1.5:3000',
    '0.0.0.0:3000',
    'localhost.evil.com',
    'evil.com:127.0.0.1',
    '127.0.0.1.nip.io',
    'localhost:3000, evil.com',
    'user@localhost',
    'localhost\n',
    '',
    null,
    undefined,
  ])('refuses %j', (host) => {
    expect(isLoopbackHost(host)).toBe(false);
  });
});

describe('hasLoopbackHeaders', () => {
  const check = (headers: Record<string, string>) => hasLoopbackHeaders(new Headers(headers));
  const host = '127.0.0.1:3000';

  it('accepts what Next hands over for a page opened on this computer', () => {
    expect(check({ host })).toBe(true);
    expect(check({ host, 'x-forwarded-host': host, 'x-forwarded-for': '127.0.0.1', origin: `http://${host}` })).toBe(true);
    expect(check({ host: '[::1]:3000', 'x-forwarded-for': '::1', origin: 'http://[::1]:3000' })).toBe(true);
    expect(check({ host: 'localhost:3000', 'x-forwarded-for': '::ffff:127.0.0.1' })).toBe(true);
  });

  it('refuses a missing host, a tunnel, a proxy, another machine and another site', () => {
    expect(check({})).toBe(false);
    expect(check({ host: 'madison.example.com' })).toBe(false);
    expect(check({ host, 'x-forwarded-host': 'madison.example.com' })).toBe(false);
    expect(check({ host, 'x-forwarded-for': '203.0.113.9' })).toBe(false);
    expect(check({ host, 'x-forwarded-for': '203.0.113.9, 127.0.0.1' })).toBe(false);
    expect(check({ host, 'x-forwarded-for': '' })).toBe(false);
    expect(check({ host, origin: 'https://evil.example' })).toBe(false);
    expect(check({ host, origin: 'http://127.0.0.1:5173' })).toBe(false);
    expect(check({ host, origin: 'null' })).toBe(false);
  });
});

describe('isReachableFromNetwork', () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));
  const listen = (host: string) =>
    new Promise<string>((resolve) => {
      server = createServer((socket) => socket.destroy()).listen(0, host, () =>
        resolve(String((server!.address() as { port: number }).port)),
      );
    });

  // 127.0.0.2 stands for a network address: a server on 127.0.0.1 does not answer there, one on every address does (Linux).
  it('is false when the port answers on 127.0.0.1 only', async () => {
    expect(await isReachableFromNetwork(await listen('127.0.0.1'), ['127.0.0.2'])).toBe(false);
  });

  it('is true when the port answers on every address', async () => {
    expect(await isReachableFromNetwork(await listen('0.0.0.0'), ['127.0.0.2'])).toBe(true);
  });

  it('is asked again when the addresses change', async () => {
    const port = await listen('0.0.0.0');
    expect(await isReachableFromNetwork(port, [])).toBe(false);
    expect(await isReachableFromNetwork(port, ['127.0.0.2'])).toBe(true);
  });

  it('is true when the answer is unclear, and asks again at the next request', async () => {
    const answers = ['unknown', 'closed'] as const;
    let asked = 0;
    const ask = async () => answers[asked++]!;
    expect(await isReachableFromNetwork('4001', ['192.0.2.1'], ask)).toBe(true);
    expect(await isReachableFromNetwork('4001', ['192.0.2.1'], ask)).toBe(false);
    expect(await isReachableFromNetwork('4001', ['192.0.2.1'], ask)).toBe(false);
    expect(asked).toBe(2);
  });

  it('asks again after an open port, which another program may have held', async () => {
    const answers = ['open', 'closed'] as const;
    let asked = 0;
    const ask = async () => answers[asked++]!;
    expect(await isReachableFromNetwork('4003', ['192.0.2.1'], ask)).toBe(true);
    expect(await isReachableFromNetwork('4003', ['192.0.2.1'], ask)).toBe(false);
  });

  it('is true on an error that is not a refused connection', async () => {
    expect(await isReachableFromNetwork('4002', ['not-an-address.invalid'])).toBe(true);
  });

  it('is true without a known port: not checked is not safe', async () => {
    expect(await isReachableFromNetwork('', [])).toBe(true);
    expect(await isReachableFromNetwork('x', [])).toBe(true);
  });
});

describe('localRefusal in a container', () => {
  afterEach(() => vi.unstubAllEnvs());
  const host = '127.0.0.1:3000';
  // No known port: without the setting this alone refuses the request.
  const refusal = (published: string | undefined, headers: Record<string, string>) => {
    vi.stubEnv('PORT', '');
    vi.stubEnv('MADISON_LOCAL_PUBLISHED', published);
    return localRefusal(new Headers({ host, ...headers }));
  };

  it.each(['172.18.0.1', '10.0.0.1', '192.168.65.1', '::ffff:172.18.0.1', 'fd00::1', '127.0.0.1'])(
    'lets in a request that Docker passed on from %s',
    async (sender) => {
      expect(await refusal('loopback', { 'x-forwarded-for': sender })).toBeNull();
    },
  );

  it.each([
    ['a tunnel', { 'x-forwarded-for': '203.0.113.9' }],
    ['a tunnel through the container network', { 'x-forwarded-for': '203.0.113.9, 172.18.0.1' }],
    ['a public address next to a private range', { 'x-forwarded-for': '172.32.0.1' }],
    ['another host name', { host: 'madison.example.com' }],
    ['a network address', { host: '192.168.1.5:3000' }],
    ['another site', { origin: 'https://evil.example' }],
  ])('still refuses %s', async (_name, headers) => {
    expect(await refusal('loopback', headers)).toBe('not_local');
  });

  it.each([undefined, '', '1', 'Loopback'])('changes nothing when the setting is %j', async (published) => {
    expect(await refusal(published, { 'x-forwarded-for': '172.18.0.1' })).toBe('not_local');
    expect(await refusal(published, {})).toBe('open_to_network');
  });
});
