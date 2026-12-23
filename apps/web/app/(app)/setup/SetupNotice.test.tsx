// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SetupAnswer } from '@madison/core/madison';

const h = vi.hoisted(() => ({ setup: null as unknown, people: undefined as unknown, peopleFailed: false }));
vi.mock('./use-setup', () => ({ useSetup: () => ({ data: h.setup }) }));
vi.mock('../settings/workspace-people', async (actual) => ({
  ...(await actual<typeof import('../settings/workspace-people')>()),
  useWorkspacePeople: ({ enabled = true } = {}) => ({ data: enabled ? h.people : undefined, isLoadingError: enabled && h.peopleFailed }),
}));

import { SetupBanner } from './SetupNotice';

const google = { platform: 'google', state: 'connected', customerId: '1', name: null, adAccountName: 'Acme', issues: [] };
const NONE = { ...google, state: 'missing', customerId: null };
const show = (over: object) => {
  h.setup = {
    cloud: false,
    attention: true,
    agentDown: false,
    agentHasKey: true,
    claude: { state: 'ok' },
    model: { provider: 'claude' },
    zernio: 'connected',
    ads: [google],
    ...over,
  } as unknown as SetupAnswer;
  render(<SetupBanner />);
  const link = screen.queryByRole('link');
  return link ? [link.textContent, link.getAttribute('href')] : null;
};
/** Who looks, in a hosted workspace of Ana. */
const as = (you: 'owner' | 'member') => ({
  you,
  me: you,
  members: [
    { userId: 'owner', name: 'Ana', email: 'ana@example.org', role: 'owner' },
    { userId: 'member', name: 'Bo', email: 'bo@example.org', role: 'member' },
  ],
  invites: [],
});
afterEach(() => {
  cleanup();
  h.people = undefined;
  h.peopleFailed = false;
});

describe('the notice over the open app', () => {
  it('leads to Ad accounts for an ad account, and says when none is chosen', () => {
    expect(show({ ads: [{ ...google, state: 'reconnect' }] })).toEqual(['Open Ad accounts', '/ad-accounts']);
    expect(screen.getByText('An ad account of Madison needs your attention.')).toBeTruthy();
    cleanup();
    expect(show({ ads: [NONE] })).toEqual(['Open Ad accounts', '/ad-accounts']);
    expect(screen.getByText('No ad account is chosen yet.')).toBeTruthy();
  });
  it('leads to the key first: with no key that works, no ad account can be read', () => {
    expect(show({ zernio: 'wrong_key', ads: [NONE] })).toEqual(['Open Settings', '/settings']);
    cleanup();
    h.people = as('owner');
    expect(show({ cloud: true, zernio: 'wrong_key', ads: [NONE] })).toEqual(['Open the set-up', '/setup']);
  });
  it('says to a member of a hosted workspace who repairs a connection, with no button', () => {
    h.people = as('member');
    expect(show({ cloud: true, zernio: 'wrong_key' })).toBeNull();
    expect(document.body.textContent).toBe(
      'A connection of Madison does not work. Ana (ana@example.org), the owner of the workspace, repairs it in Settings.',
    );
    cleanup();
    expect(show({ cloud: true, ads: [NONE] }), 'a member can look at the ad accounts').toEqual(['Open Ad accounts', '/ad-accounts']);
    cleanup();
    h.people = undefined;
    expect(show({ cloud: true, zernio: 'wrong_key' }), 'until the role is known').toBeNull();
    expect(screen.getByText('A connection of Madison needs your attention.')).toBeTruthy();
  });
  it('keeps the button where the people of the workspace cannot be read', () => {
    h.peopleFailed = true;
    expect(show({ cloud: true, zernio: 'wrong_key' })).toEqual(['Open the set-up', '/setup']);
  });
  it('is quiet while there is no model yet, and says it when a model was lost or its stored key does not open', () => {
    const needed = { claude: { state: 'needed', kind: null }, model: { runtime: 'claude', needed: true } };
    expect(show({ ...needed, modelNone: true })).toBeNull();
    expect(document.body.textContent).toBe('');
    cleanup();
    expect(show(needed)).toEqual(['Open Settings', '/settings']);
    cleanup();
    expect(show({ ...needed, modelNone: true, ads: [{ ...google, state: 'reconnect' }] })).toEqual(['Open Ad accounts', '/ad-accounts']);
    cleanup();
    // The key that does not open has the notice of the keys.
    h.people = as('owner');
    expect(show({ cloud: true, ...needed })).toBeNull();
  });
  it('is quiet when nothing needs a person, and for a missing key in the cloud, which has its own notice', () => {
    expect(show({ attention: false })).toBeNull();
    cleanup();
    expect(show({ cloud: true, zernio: 'no_key', ads: [NONE] })).toBeNull();
  });
});
