import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';

const h = vi.hoisted(() => ({ requireStaffApi: vi.fn() }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@madison/core/madison', async () => ({ readBrainAsset: (await import('@madison/core/madison/brain/read-asset')).readBrainAsset }));

import { GET } from '../brain/asset/route';

const fetchMock = vi.fn<typeof fetch>();
const ask = (path: string) => GET(new Request(`https://madison.test/api/brain/asset?path=${encodeURIComponent(path)}`));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('MADISON_AGENT_URL', 'https://madison-agent.test');
  vi.stubEnv('MADISON_AGENT_TOKEN', 'token');
  h.requireStaffApi.mockResolvedValue({ userId: 'u1' });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('GET /api/brain/asset', () => {
  it('passes an SVG on with headers that let it run nothing, whatever the service said it was', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<svg/>', { headers: { 'Content-Type': 'text/html' } }));
    const response = await ask('assets/brand/logo & mark.svg');

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<svg/>');
    expect(response.headers.get('Content-Type')).toBe('image/svg+xml');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
    expect(response.headers.get('Cache-Control')).toBe('private, max-age=300');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://madison-agent.test/brain/asset?path=assets%2Fbrand%2Flogo%20%26%20mark.svg');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer token' });
  });

  it('gives a file that is not an image as a download, with its name in any alphabet', async () => {
    fetchMock.mockResolvedValueOnce(new Response('# Voz'));
    const response = await ask('assets/copy/guía (nueva).md');
    expect(response.headers.get('Content-Disposition')).toBe("attachment; filename*=UTF-8''gu%C3%ADa%20%28nueva%29.md");
  });

  it('answers 401 to a logged-out caller without asking the service', async () => {
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await ask('assets/brand/logo.svg')).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a path outside assets and a type that is not served without asking the service', async () => {
    for (const path of [
      '',
      'CLAUDE.md',
      '/assets/logo.svg',
      'knowledge/business/icp.md',
      'assets/page.html',
      'assets/film.mp4',
      'assets/constructor',
    ]) {
      expect((await ask(path)).status, path).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('relays the refusal of the service, and 503 when it cannot be reached, neither cached', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 'not_found', message: 'no such asset' } }, { status: 404 }));
    const missing = await ask('assets/../x.png');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('Cache-Control')).toBe('private, no-store');
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect((await ask('assets/brand/logo.svg')).status).toBe(503);
  });
});
