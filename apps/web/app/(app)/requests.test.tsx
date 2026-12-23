// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ left: vi.fn(), open: null as null | ((details?: { errorId?: string }) => void) }));
vi.mock('@/libs/auth/signed-out', () => ({
  leaveWhenSignedOut: (response: Response) => {
    if (response.status === 401) h.left();
  },
}));
vi.mock('@/components/shell/SupportChat', () => ({ useSupportChat: () => h.open }));

import { deleteRule, stopAutomaticRules } from './rules/rules-api';
import { ErrorBanner, getJson, postJson } from './paged-list';

const answer = vi.fn<() => Response>();
beforeEach(() => {
  h.left.mockReset();
  h.open = null;
  vi.stubGlobal('fetch', async () => answer());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const reason = (work: Promise<unknown>) =>
  work.then(
    () => 'no error',
    (error: Error) => error.message,
  );

it('puts the page of a proxy in plain words, and says of a write that it may be done', async () => {
  answer.mockImplementation(() => new Response('<h1>502 Bad Gateway</h1>', { status: 502 }));
  expect(await reason(getJson('/api/x'))).toBe('Madison does not answer right now. Try again in a minute.');
  const unsure = 'Madison does not answer right now. It may still be done: look before you try again.';
  expect(await reason(postJson('/api/x', {}))).toBe(unsure);
  expect(await reason(stopAutomaticRules())).toBe(unsure);
  expect(await reason(deleteRule({ id: 'r1', customerId: 'c1' }))).toBe(unsure);
});

it('takes a logged-out person from Rules to the login page', async () => {
  answer.mockImplementation(() => Response.json({ error: 'Log in first' }, { status: 401 }));
  await reason(stopAutomaticRules());
  await reason(deleteRule({ id: 'r1', customerId: 'c1' }));
  expect(h.left).toHaveBeenCalledTimes(2);
});

it("gives the error's id to support, and closes the dialog first; an error without an id has no button", () => {
  const order: string[] = [];
  h.open = (details) => void order.push(`open ${details?.errorId}`);
  render(<ErrorBanner message="Something went wrong. (Error ID: ABCD2345)" leave={() => void order.push('leave')} />);
  fireEvent.click(screen.getByRole('button', { name: 'Contact support' }));
  expect(order).toEqual(['leave', 'open ABCD2345']);
  cleanup();
  render(<ErrorBanner message="Give the rule a name." />);
  expect(screen.queryByRole('button')).toBeNull();
});
