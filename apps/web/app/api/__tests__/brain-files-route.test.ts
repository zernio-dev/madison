import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';

const h = vi.hoisted(() => ({ requireStaffApi: vi.fn() }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));

import { GET as readFile } from '../brain/file/route';
import { GET as readTree } from '../brain/files/route';

let scratch: string;
const ask = (path: string) => readFile(new Request(`https://madison.test/api/brain/file?path=${encodeURIComponent(path)}`));

beforeEach(() => {
  vi.resetAllMocks();
  h.requireStaffApi.mockResolvedValue({ userId: 'u1' });
  scratch = realpathSync(mkdtempSync(join(tmpdir(), 'brain-files-route-')));
  mkdirSync(join(scratch, 'company'));
  mkdirSync(join(scratch, 'outside'));
  writeFileSync(join(scratch, 'company', 'README.md'), '# Hi');
  writeFileSync(join(scratch, 'outside', 'secret.txt'), 'secret');
  symlinkSync('/etc/passwd', join(scratch, 'company', 'passwd'));
  symlinkSync(join(scratch, 'outside'), join(scratch, 'company', 'out'));
  vi.stubEnv('MADISON_COMPANY_DIR', join(scratch, 'company'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  // The folder that beforeEach made with mkdtemp, nothing else.
  rmSync(scratch, { recursive: true, force: true });
});

describe('GET /api/brain/files', () => {
  it('lists the tree, not cached', async () => {
    const response = await readTree();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toMatchObject({
      children: [{ name: 'README.md', path: 'README.md', type: 'file', size: 4 }],
      truncated: false,
    });
  });

  it('answers 401 to a logged-out caller and reads nothing', async () => {
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await readTree()).status).toBe(401);
  });

  it('answers 404 when there is no company folder', async () => {
    vi.stubEnv('MADISON_COMPANY_DIR', join(scratch, 'missing'));
    expect((await readTree()).status).toBe(404);
  });
});

describe('GET /api/brain/file', () => {
  it('sends a file as JSON, not cached', async () => {
    const response = await ask('README.md');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Content-Type')).toContain('application/json');
    expect(await response.json()).toEqual({ kind: 'text', path: 'README.md', size: 4, markdown: true, content: '# Hi' });
  });

  it('answers 401 to a logged-out caller', async () => {
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await ask('README.md')).status).toBe(401);
  });

  it('refuses a path that leaves the folder, with 400', async () => {
    for (const path of ['', '../outside/secret.txt', '/etc/passwd', 'README.md\0', 'passwd', 'out/secret.txt', '.git/config']) {
      expect((await ask(path)).status, path).toBe(400);
    }
    expect((await readFile(new Request('https://madison.test/api/brain/file'))).status).toBe(400);
  });

  it('answers 404 for a file that is not there', async () => {
    expect((await ask('nothing.md')).status).toBe(404);
  });
});
