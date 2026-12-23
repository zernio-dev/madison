import { afterEach, expect, it, vi } from 'vitest';

import { FAKE_SECRETS } from '@madison/errors/leaks';

import { onRequestError } from './instrumentation';

afterEach(() => vi.restoreAllMocks());

it('logs an error of a page once, masked, with the id that the page shows and the pattern of the route', async () => {
  const lines: string[] = [];
  vi.spyOn(console, 'error').mockImplementation((line: string) => void lines.push(line));
  const error = Object.assign(new Error(`Failed query: select 1 ${FAKE_SECRETS.providerKey}\nparams: ann@example.com`), {
    digest: '2839471234',
  });
  await onRequestError(
    error,
    { path: '/reports/secret-id?invite=token', method: 'GET', headers: {} },
    {
      routerKind: 'App Router',
      routePath: '/reports/[id]',
      routeType: 'render',
      renderSource: 'react-server-components',
      revalidateReason: undefined,
    },
  );
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain('error 2839471234 GET /reports/[id]: Error: Failed query: select 1');
  expect(lines[0]).not.toMatch(/ann@|secret-id|token/);
  expect(lines[0]).not.toContain(FAKE_SECRETS.providerKey);
});
