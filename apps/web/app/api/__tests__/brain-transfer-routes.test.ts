import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';

const h = vi.hoisted(() => ({ requireStaffApi: vi.fn() }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));

import { GET } from '../brain/export/route';
import { POST } from '../brain/import/route';

const SITE = 'http://127.0.0.1:3000';
const TOKEN = 'b'.repeat(64);
const fetchMock = vi.fn<typeof fetch>();

const SETTINGS = 'workspace:\n  id: dani-bikes\n  name: Dani Cycles\naccounts: []\n';
const plan = (extra: Record<string, unknown> = {}) => ({
  ok: true,
  plan: {
    files: 1,
    added: [],
    changed: ['CLAUDE.md'],
    unchanged: 0,
    removed: [],
    skipped: [],
    workspace: { id: 'dani-bikes', zipId: null, name: 'Dani', zipName: null },
    mergeConflict: null,
    settings: null,
    token: TOKEN,
    ...extra,
  },
});

const get = (query = '') => GET(new Request(`${SITE}/api/brain/export${query}`));
const post = (query: string, body: BodyInit | null = new Uint8Array([1, 2, 3]), origin = SITE, headers: Record<string, string> = {}) =>
  POST(new Request(`${SITE}/api/brain/import?${query}`, { method: 'POST', headers: { host: '127.0.0.1:3000', origin, ...headers }, body }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('MADISON_AUTH', 'local');
  vi.stubEnv('MADISON_AGENT_URL', 'https://madison-agent.test');
  vi.stubEnv('MADISON_AGENT_TOKEN', 'token');
  h.requireStaffApi.mockResolvedValue({ userId: 'u1' });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('GET /api/brain/export', () => {
  it("streams madison-agentd's zip under its name", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(new Uint8Array([0x50, 0x4b]), { headers: { 'content-disposition': 'attachment; filename="dani-bikes-brain.zip"' } }),
    );
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Disposition')).toBe('attachment; filename="dani-bikes-brain.zip"');
    expect(response.headers.get('Content-Type')).toBe('application/zip');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([0x50, 0x4b]));
    expect(fetchMock.mock.calls[0]![0]).toBe('https://madison-agent.test/company/brain/export');
  });

  it('takes no name from the service that is not a plain file name', async () => {
    fetchMock.mockResolvedValueOnce(new Response('x', { headers: { 'content-disposition': 'attachment; filename="../../x.sh"' } }));
    expect((await get()).headers.get('Content-Disposition')).toBe('attachment; filename="company-brain.zip"');
  });

  it('does not exist on the hosted Madison, and needs a logged-in owner', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    expect((await get()).status).toBe(404);
    vi.stubEnv('MADISON_AUTH', 'local');
    h.requireStaffApi.mockRejectedValueOnce(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await get()).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says with ?check=1 if the export can start, and reads no zip', async () => {
    const cancel = vi.fn();
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })));
    const response = await get('?check=1');
    expect(response.status).toBe(204);
    expect(cancel).toHaveBeenCalledOnce();
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: { code: 'conflict', message: 'the brain has more than 5000 files' } }, { status: 409 }),
    );
    expect((await get('?check=1')).status).toBe(409);
  });
});

describe('POST /api/brain/import', () => {
  it('previews: the zip goes to madison-agentd as it is, and the settings text stays on the server', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(plan({ settings: SETTINGS })));
    const response = await post('mode=preview');
    expect(response.status).toBe(200);
    const { preview, mayReplace } = (await response.json()) as { preview: Record<string, unknown>; mayReplace: boolean };
    expect(mayReplace).toBe(true);
    expect(preview.changed).toEqual(['CLAUDE.md']);
    expect(preview).not.toHaveProperty('settings');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://madison-agent.test/company/brain/import?mode=preview');
    expect(init?.headers).toMatchObject({ 'Content-Type': 'application/zip', Authorization: 'Bearer token' });
    expect(new Uint8Array(init?.body as Uint8Array)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('imports after a new preview with the same token, and refuses a token that is not the one of now', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(plan()));
    fetchMock.mockResolvedValueOnce(
      Response.json({ ok: true, result: { commit: 'c'.repeat(40), added: 0, changed: 1, removed: 0, settingsChanged: false } }),
    );
    const done = await post(`mode=merge&token=${TOKEN}`);
    expect(done.status).toBe(200);
    expect(fetchMock.mock.calls[1]![0]).toBe(`https://madison-agent.test/company/brain/import?mode=merge&token=${TOKEN}`);

    fetchMock.mockResolvedValueOnce(Response.json(plan()));
    expect((await post(`mode=replace&token=${'0'.repeat(64)}`)).status).toBe(409);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('undoes an import with no zip: the commit goes to madison-agentd, which checks it is still the last one', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ok: true, result: { commit: 'd'.repeat(40), settingsChanged: false } }));
    const done = await post(`mode=undo&commit=${'c'.repeat(40)}`, null);
    expect(done.status).toBe(200);
    expect(((await done.json()) as { result: { commit: string } }).result.commit).toBe('d'.repeat(40));
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`https://madison-agent.test/company/brain/import?mode=undo&commit=${'c'.repeat(40)}`);
    expect(init?.method).toBe('POST');

    fetchMock.mockResolvedValueOnce(
      Response.json({ error: { code: 'conflict', message: 'the brain changed since the import' } }, { status: 409 }),
    );
    expect((await post(`mode=undo&commit=${'c'.repeat(40)}`, null)).status).toBe(409);
    expect((await post('mode=undo&commit=abc', null)).status).toBe(400);
    expect((await post(`mode=undo&commit=${'c'.repeat(40)}`, null, 'https://evil.example')).status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('refuses settings that Madison would not start with, before any change', async () => {
    fetchMock.mockResolvedValue(Response.json(plan({ settings: 'workspace:\n  id: dani-bikes\nunknownKey: 1\n' })));
    const response = await post(`mode=merge&token=${TOKEN}`);
    expect(response.status).toBe(400);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("relays madison-agentd's reason for a bad zip", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: { code: 'invalid_request', message: 'the zip has "a.md" twice' } }, { status: 400 }),
    );
    const response = await post('mode=preview');
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe('the zip has "a.md" twice');
  });

  it('refuses another site, the hosted Madison, a wrong mode or token, an empty or too big body, without asking the service', async () => {
    expect((await post('mode=preview', undefined, 'https://evil.example')).status).toBe(403);
    expect((await post('mode=preview', null)).status).toBe(400);
    expect((await post('mode=other')).status).toBe(400);
    expect((await post('mode=merge')).status).toBe(400);
    expect((await post('mode=merge&token=xyz')).status).toBe(400);
    expect((await post('mode=preview', new Uint8Array(1), SITE, { 'content-length': String(51 * 1024 * 1024) })).status).toBe(400);
    expect((await post('mode=preview', new Uint8Array(50 * 1024 * 1024 + 1))).status).toBe(400);
    vi.stubEnv('MADISON_AUTH', '');
    expect((await post('mode=preview')).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
