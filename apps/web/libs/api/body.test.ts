import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { MAX_IMPORT_FILES } from '@madison/core/madison/brain/store/import-parts';

vi.mock('@/libs/auth', () => ({ requireStaffApi: vi.fn() }));
vi.mock('@/libs/auth/cloud-staff', () => ({ isCloudMode: () => false }));

import { BODY_LIMITS, MAX_VALUES } from './body';
import { readFormData, readJsonBody, withoutWorkspace } from './route';

const MB = 1024 * 1024;
const PIECE = 64 * 1024;

/** A request that sends its body in pieces, with no length or with the one in `headers`. `sent` is what the reader took of it. */
function inPieces(body: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) {
  const seen = { sent: 0, stopped: false };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const piece = body.subarray(seen.sent, seen.sent + PIECE);
        if (piece.length === 0) return controller.close();
        seen.sent += piece.length;
        controller.enqueue(piece);
      },
      cancel() {
        seen.stopped = true;
      },
    },
    { highWaterMark: 0 },
  );
  const request = new Request('https://app.example/api/x', { method: 'POST', body: stream, headers, duplex: 'half' } as RequestInit);
  return { request, seen };
}
/** A JSON text of exactly `bytes` bytes. */
const textOf = (bytes: number) => new TextEncoder().encode(`"${'a'.repeat(bytes - 2)}"`);
const answerOf = async (read: (request: Request) => Promise<unknown>, request: Request) => {
  const response = await withoutWorkspace('test', async () => Response.json({ length: String(await read(request)).length }))();
  return { status: response.status, body: await response.json() };
};
const tooBig = (most: string) => ({
  status: 413,
  body: expect.objectContaining({ error: `This request is too big. The most is ${most}`, code: 'payload_too_large' }),
});

describe('the body of a request', () => {
  it.each([
    ['no length', {}],
    ['a length that is too small', { 'content-length': '10' }],
    ['a length that is too big', { 'content-length': String(500 * MB) }],
    ['a length that is no number', { 'content-length': 'many' }],
  ])('is counted while it is read, with %s: the limit itself passes, one byte more is a 413', async (_, headers) => {
    const most = inPieces(textOf(MB), headers);
    expect(await answerOf(readJsonBody, most.request)).toEqual({ status: 200, body: { length: MB - 2 } });
    const over = inPieces(textOf(MB + 1), headers);
    expect(await answerOf(readJsonBody, over.request)).toEqual(tooBig('1 MB'));
  });

  it('is not read past the limit', async () => {
    const { request, seen } = inPieces(textOf(20 * MB));
    expect(await answerOf(readJsonBody, request)).toEqual(tooBig('1 MB'));
    expect(seen).toEqual({ sent: MB + PIECE, stopped: true });
  });

  it('counts bytes, not characters, and reads a character that two pieces share', async () => {
    const text = JSON.stringify('€'.repeat(100_000));
    expect(await readJsonBody(inPieces(new TextEncoder().encode(text)).request)).toBe('€'.repeat(100_000));
    const long = new TextEncoder().encode(JSON.stringify('€'.repeat(400_000)));
    expect(await answerOf(readJsonBody, inPieces(long).request)).toEqual(tooBig('1 MB'));
  });

  it('that is no JSON, empty, missing or cut off is a 400 as before', async () => {
    const cut = new ReadableStream({ pull: (controller) => controller.error(new Error('the person left')) });
    for (const body of ['{', '', undefined, cut]) {
      const request = new Request('https://app.example/api/x', { method: 'POST', body, duplex: 'half' } as RequestInit);
      expect(await answerOf(readJsonBody, request)).toMatchObject({ status: 400, body: { error: 'Invalid or missing JSON body' } });
    }
  });

  it('of too many values is a 413, and is not parsed', async () => {
    const many = new TextEncoder().encode(`{"files":[${'{},'.repeat((4 * MB - 20) / 3)}{}]}`);
    // Only a number or a word: a failed test would print the whole list.
    const answer = (read: Promise<unknown>) =>
      read.then(
        (list) => (list as unknown[]).length,
        (error: { status?: number }) => `refused ${error.status}`,
      );
    const parse = vi.spyOn(JSON, 'parse');
    try {
      expect(await answer(readJsonBody(inPieces(many).request, BODY_LIMITS.BRAIN_IMPORT_LIST))).toBe('refused 413');
      expect(parse.mock.calls.length).toBe(0);
    } finally {
      parse.mockRestore();
    }
    const list = (length: number) => inPieces(new TextEncoder().encode(JSON.stringify(Array(length).fill(0)))).request;
    // The list itself is one, and its items are the others.
    expect(await answer(readJsonBody(list(MAX_VALUES - 1)))).toBe(MAX_VALUES - 1);
    expect(await answer(readJsonBody(list(MAX_VALUES)))).toBe('refused 413');
    // The events of the agent service have no limit.
    expect(await answer(readJsonBody(list(MAX_VALUES), BODY_LIMITS.AGENT_EVENTS))).toBe(MAX_VALUES);
  });

  it('counts no sign inside a text: a full import list with such names is read', async () => {
    const files = Array.from({ length: MAX_IMPORT_FILES * 2 }, (_, n) => ({
      path: `${n},[{,"\\${',['.repeat(40)}\\`,
      size: 25 * MB,
      sha256: 'f'.repeat(64),
    }));
    const text = JSON.stringify({ files });
    const read = await readJsonBody(inPieces(new TextEncoder().encode(text)).request, BODY_LIMITS.BRAIN_IMPORT_LIST);
    expect(JSON.stringify(read) === text).toBe(true);
  });

  it('that is a form keeps its fields and its files, and has a limit too', async () => {
    const form = async (bytes: number) => {
      const data = new FormData();
      data.set('text', 'Hello €');
      data.append('images', new File([new Uint8Array(bytes).fill(7)], 'a.png', { type: 'image/png' }));
      const whole = new Response(data);
      return inPieces(new Uint8Array(await whole.arrayBuffer()), { 'content-type': whole.headers.get('content-type')! }).request;
    };
    const read = await readFormData(await form(4 * MB), BODY_LIMITS.CHAT_MESSAGE);
    const image = read.get('images') as File;
    expect([read.get('text'), image.name, image.type, image.size]).toEqual(['Hello €', 'a.png', 'image/png', 4 * MB]);
    expect(new Uint8Array(await image.arrayBuffer()).every((byte) => byte === 7)).toBe(true);
    expect(await answerOf((request) => readFormData(request, BODY_LIMITS.CHAT_MESSAGE), await form(5 * MB))).toMatchObject({
      status: 413,
      body: { error: 'The images of one message can total at most 4 MB' },
    });
  });
});

describe('the limits of the routes', () => {
  const API = join(__dirname, '../../app');
  const routes = readdirSync(API, { recursive: true, encoding: 'utf8' })
    .map((file) => file.split(sep).join('/'))
    .filter((file) => /(^|\/)route\.[jt]sx?$/.test(file))
    .map((file) => ({ file, source: readFileSync(join(API, file), 'utf8') }));

  it('are the default but for the routes that take more on purpose, and for the sign-in', () => {
    const own = routes.flatMap(({ file, source }) => [...source.matchAll(/BODY_LIMITS\.(\w+)/g)].map(([, limit]) => [file, limit]));
    expect(Object.fromEntries(own)).toEqual({
      'api/auth/[...all]/route.ts': 'SIGN_IN',
      'api/brain/import/route.ts': 'BRAIN_IMPORT_LIST',
      'api/brain/storage/route.ts': 'BRAIN_CHANGE',
      'api/chat/sessions/[id]/messages/route.ts': 'CHAT_MESSAGE',
      'api/chat/sessions/[id]/respond/route.ts': 'TOOL_INPUT',
      'api/chat/sessions/[id]/staged/route.ts': 'BRAIN_CHANGE',
      'api/internal/madison/agent-actions/route.ts': 'TOOL_INPUT',
      'api/internal/madison/agent-events/route.ts': 'AGENT_EVENTS',
    });
  });

  it('hold for each route: none reads the body of its request itself, but for the zip of a brain import', () => {
    const files = (pattern: RegExp) => routes.filter(({ source }) => pattern.test(source)).map(({ file }) => file);
    expect(files(/\breq(?:uest)?\s*\.\s*(?:json|text|formData|arrayBuffer|blob|bytes|clone)\(/)).toEqual([]);
    // The sign-in asks only whether there is a body.
    expect(files(/\breq(?:uest)?\s*\.\s*body\b/).sort()).toEqual(['api/auth/[...all]/route.ts', 'api/brain/import/route.ts']);
    expect(files(/\.getReader\(/)).toEqual(['api/brain/import/route.ts']);
  });

  it('leave room for the files of a brain import and of a change of the brain', () => {
    const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
    const files = Array.from({ length: MAX_IMPORT_FILES * 2 }, () => ({ path: 'a'.repeat(250), size: 25 * MB, sha256: 'f'.repeat(64) }));
    expect(bytes({ files })).toBeLessThan(BODY_LIMITS.BRAIN_IMPORT_LIST);
    const changed = Array.from({ length: 1000 }, () => ({ path: '€'.repeat(1024), version: 'v'.repeat(200) }));
    expect(bytes({ files: changed })).toBeLessThan(BODY_LIMITS.BRAIN_CHANGE);
  });
});
