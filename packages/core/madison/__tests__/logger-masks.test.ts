import { afterEach, expect, it, vi } from 'vitest';

import { FAKE_SECRETS, fakeProviderError } from '@madison/errors/leaks';

import { logger } from '../../logger';

afterEach(() => vi.restoreAllMocks());

it('writes an error with no key, no email and no value of a query, and keeps what says where it is from', () => {
  const lines: string[] = [];
  vi.spyOn(console, 'error').mockImplementation((line: string) => void lines.push(line));
  const cause = new Error(fakeProviderError());
  const query = new Error('Failed query: insert into "people" values ($1)\nparams: ann@example.com,Ann', { cause });
  logger.error(`[route] ${query.message}`, { error: query, workspaceId: 'ws-1' });
  logger.error('text', { error: fakeProviderError() });
  for (const name of ['providerKey', 'zernioKey', 'bearer', 'email', 'database'] as const)
    expect(lines.join('\n'), name).not.toContain(FAKE_SECRETS[name]);
  expect(lines.join('\n')).not.toMatch(/ann@|,Ann/);
  const first = JSON.parse(lines[0]!) as Record<string, string>;
  expect(first).toMatchObject({
    message: '[route] Failed query: insert into "people" values ($1)',
    errorType: 'Error',
    workspaceId: 'ws-1',
  });
  expect(first.errorStack).toContain('logger-masks.test.ts');
});
