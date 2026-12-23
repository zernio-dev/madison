import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_OWNER_NAME, lookupOwnerName, lookupOwnerProfile, readOwnerName, safeImageUrl, shortName } from '../setup/owner-name';

const KEY = 'zk_typed_by_the_owner_0123456789';
const fake = vi.fn<typeof fetch>();

beforeEach(() => {
  fake.mockReset();
  vi.stubGlobal('fetch', fake);
});
afterEach(() => vi.unstubAllGlobals());

describe('the name of the owner', () => {
  it('is the name of the person of the key, asked with the key in the header and nowhere else', async () => {
    fake.mockImplementation(async () => Response.json({ _id: 'u1', name: ' Ana Example ', isRoot: true }));
    expect(await readOwnerName(KEY, {})).toBe('Ana Example');
    const [url, init] = fake.mock.calls[0]!;
    expect(String(url)).toBe('https://zernio.com/api/v1/users/me');
    expect(String(url)).not.toContain(KEY);
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${KEY}`);
  });

  it('is asked at the ZERNIO_URL of the settings', async () => {
    fake.mockImplementation(async () => Response.json({ name: 'Ana Example' }));
    await readOwnerName(KEY, { ZERNIO_URL: 'http://127.0.0.1:9' });
    expect(String(fake.mock.calls[0]![0])).toBe('http://127.0.0.1:9/api/v1/users/me');
  });

  it('is the start of the email when there is no name', async () => {
    fake.mockImplementation(async () => Response.json({ name: '  ', email: 'pat.example@mail.test' }));
    expect(await readOwnerName(KEY, {})).toBe('pat.example');
  });

  it('is cut to 80 characters', async () => {
    fake.mockImplementation(async () => Response.json({ name: 'x'.repeat(200) }));
    expect(await readOwnerName(KEY, {})).toHaveLength(80);
  });

  it.each([
    ['an error', () => new Response('down', { status: 500 })],
    ['a refusal', () => Response.json({ error: 'no', code: 'insufficient_permissions' }, { status: 403 })],
    ['an answer of another shape', () => Response.json({ name: 5 })],
    ['no name and no email', () => Response.json({ _id: 'u1' })],
    ['a text that is not JSON', () => new Response('<html>')],
  ])('is "Owner" after %s, and null for a caller that keeps its name', async (_name, answer) => {
    fake.mockImplementation(async () => answer());
    expect(await readOwnerName(KEY, {})).toBe(DEFAULT_OWNER_NAME);
    expect(await lookupOwnerName(KEY, {})).toBeNull();
  });

  it('is "Owner" when ZERNIO_URL is not an http(s) address, and asks nobody', async () => {
    expect(await readOwnerName(KEY, { ZERNIO_URL: 'file:///etc' })).toBe('Owner');
    expect(fake).not.toHaveBeenCalled();
  });

  it('is "Owner" when Zernio cannot be reached, and nothing that is thrown has the key', async () => {
    fake.mockRejectedValue(new Error(`offline ${KEY}`));
    await expect(readOwnerName(KEY, {})).resolves.toBe('Owner');
  });

  it('is "Owner" when Zernio is slow, and does not wait for it', async () => {
    fake.mockImplementation(
      (_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))),
    );
    const started = Date.now();
    expect(await readOwnerName(KEY, {}, { timeoutMs: 50 })).toBe('Owner');
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('the profile of the owner', () => {
  it('has the name and the email that Zernio gives', async () => {
    fake.mockImplementation(async () => Response.json({ name: 'Ana Example', email: ' ana@example.com ' }));
    expect(await lookupOwnerProfile(KEY, {})).toEqual({ name: 'Ana Example', email: 'ana@example.com', image: null, answered: true });
  });

  it('has no email when Zernio gives none, and says that it answered', async () => {
    fake.mockImplementation(async () => Response.json({ name: 'Ana Example' }));
    expect(await lookupOwnerProfile(KEY, {})).toEqual({ name: 'Ana Example', email: null, image: null, answered: true });
  });

  it('says that it did not answer after an error, a bad URL or a timeout', async () => {
    fake.mockImplementation(async () => new Response('down', { status: 500 }));
    expect(await lookupOwnerProfile(KEY, {})).toEqual({ name: null, email: null, image: null, answered: false });
    expect(await lookupOwnerProfile(KEY, { ZERNIO_URL: 'file:///etc' })).toEqual({ name: null, email: null, image: null, answered: false });
  });
});

describe('the profile picture of the owner', () => {
  const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';

  it('is the `image` that Zernio gives, when it is an https address', async () => {
    fake.mockImplementation(async () => Response.json({ name: 'Ana Example', image: ' https://pics.example.test/ana.png ' }));
    expect(await lookupOwnerProfile(KEY, {})).toMatchObject({
      name: 'Ana Example',
      image: 'https://pics.example.test/ana.png',
      answered: true,
    });
  });

  it('comes with a name of at most 80 characters, with no half of an emoji at its end', () => {
    expect(shortName('Ana')).toBe('Ana');
    expect(shortName('a'.repeat(500))).toBe('a'.repeat(80));
    expect(shortName(`${'a'.repeat(79)}😀😀`)).toBe(`${'a'.repeat(79)}😀`);
    expect(shortName('😀'.repeat(200))).toBe('😀'.repeat(80));
  });

  it('is a small inline raster picture too, as the made-up one of the fake Zernio', () => {
    expect(safeImageUrl(PIXEL)).toBe(PIXEL);
  });

  it.each([
    ['http', 'http://pics.example.test/ana.png'],
    ['javascript:', 'javascript:alert(1)'],
    ['an inline SVG', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='],
    ['an inline text', 'data:text/html;base64,PGI+'],
    ['a name and password in the address', 'https://ana:secret@pics.example.test/a.png'],
    ['no address', 'ana.png'],
    ['a very long address', `https://pics.example.test/${'a'.repeat(2100)}`],
    ['an empty text', '  '],
  ])('is no picture for %s', (_name, value) => {
    expect(safeImageUrl(value)).toBeNull();
  });

  it('is no picture, and the rest stays, when `image` is not a text', async () => {
    fake.mockImplementation(async () => Response.json({ name: 'Ana Example', image: { url: 'x' } }));
    expect(await lookupOwnerProfile(KEY, {})).toMatchObject({ name: 'Ana Example', image: null, answered: true });
  });
});
