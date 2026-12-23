import { afterEach, expect, it, vi } from 'vitest';

import { fakeProviderError, leaksIn } from '@madison/errors/leaks';

const h = vi.hoisted(() => ({ handler: vi.fn() }));
vi.mock('@/libs/auth', () => ({ getAuth: () => ({ handler: h.handler }), openSessionLook: async () => async () => true }));

import { GET, POST } from '../[...all]/route';

afterEach(() => vi.restoreAllMocks());

it('answers an error that is no refusal in plain words, and sends a person who comes back from Google or Zernio to the login page', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  h.handler.mockRejectedValue(new Error(fakeProviderError()));
  const started = await POST(new Request('https://app.example/api/auth/sign-in/social', { method: 'POST' }));
  const { message } = (await started.json()) as { message: string };
  expect(started.status).toBe(500);
  expect(message).toMatch(/^Madison could not do this now\. Try again in a minute\. \(Error ID: [A-Z0-9]{8}\)$/);
  expect(leaksIn(message)).toEqual([]);

  // Google's way back, and Zernio's of a self-hosted install.
  for (const path of ['callback/google', 'zernio/callback']) {
    const back = await GET(new Request(`https://app.example/api/auth/${path}?code=secret-code&state=s`));
    expect([back.status, back.headers.get('location')]).toEqual([302, '/?error=sign_in_broke']);
  }
  expect(log).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(log.mock.calls)).not.toContain('secret-code');
});

it('gives the login library a small body as it came, and refuses a long one before the library sees it', async () => {
  h.handler
    .mockReset()
    .mockImplementation(async (request: Request) =>
      Response.json({ url: request.url, method: request.method, cookie: request.headers.get('cookie'), body: await request.json() }),
    );
  const url = 'https://app.example/api/auth/sign-in/social?x=1';
  const post = (size: number) =>
    POST(
      new Request(url, {
        method: 'POST',
        headers: { cookie: 'a=b', 'content-type': 'application/json', 'content-length': '5' },
        body: JSON.stringify('a'.repeat(size - 2)),
      }),
    );
  const most = 64 * 1024;
  expect(await (await post(most)).json()).toEqual({ url, method: 'POST', cookie: 'a=b', body: 'a'.repeat(most - 2) });
  expect(h.handler).toHaveBeenCalledTimes(1);
  const refused = await post(most + 1);
  expect([refused.status, refused.headers.get('cache-control')]).toEqual([413, 'no-store']);
  expect(await refused.json()).toEqual({ message: 'This request is too big. The most is 64 KB' });
  expect(h.handler).toHaveBeenCalledTimes(1);
});

it('gives a refusal of the log out as the library made it, and an error for a success that did not end the session', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const logOut = () => POST(new Request('https://app.example/api/auth/sign-out', { method: 'POST' }));
  for (const status of [403, 429]) {
    h.handler.mockReset().mockResolvedValue(new Response(null, { status }));
    expect((await logOut()).status).toBe(status);
  }
  expect(log).not.toHaveBeenCalled();
  h.handler.mockReset().mockResolvedValue(Response.json({ success: true }));
  expect((await logOut()).status).toBe(500);
  expect(log).toHaveBeenCalledOnce();
});
