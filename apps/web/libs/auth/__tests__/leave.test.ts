// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ signOut: vi.fn() }));
vi.mock('../client', () => ({ authClient: { signOut: h.signOut } }));

import { rememberLogin, startedLogin } from '@/app/(app)/setup/started-login';
import { keepAskedPage, takeAskedPage } from '@/libs/setup/after-setup';

import { leaveDeletedWorkspace, signOutHere } from '../leave';
import { keepDraft, leaveWhenSignedOut, markEnding, takeDraft } from '../signed-out';

const assign = vi.fn();
const refused = () => leaveWhenSignedOut(new Response(null, { status: 401 }));

beforeEach(() => {
  assign.mockReset();
  h.signOut.mockReset().mockResolvedValue({ data: { success: true } });
  vi.stubGlobal('location', { assign, pathname: '/chat', search: '?conversation=652f1c2e9b1e8a0012345678' });
});
afterEach(() => {
  markEnding(false);
  vi.unstubAllGlobals();
});

describe('a logout', () => {
  it('is not an ended session: another request of the page that gets a 401 does not send the browser elsewhere', async () => {
    h.signOut.mockImplementation(async () => refused());
    await signOutHere();
    refused();
    expect(assign).not.toHaveBeenCalled();
  });

  it.each([
    ['nothing answers', () => Promise.reject(new Error('offline'))],
    ['the server answers with an error', async () => ({ data: null, error: { status: 500 } })],
  ])('that fails, as %s, throws and leaves the page as it was: a later 401 opens the login', async (_why, answer) => {
    h.signOut.mockImplementation(answer);
    await expect(signOutHere()).rejects.toThrow();
    refused();
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it('after the delete of the workspace never sends the browser to the login, also when the logout fails', async () => {
    markEnding(true);
    h.signOut.mockRejectedValue(new Error('offline'));
    await leaveDeletedWorkspace();
    refused();
    expect(assign).not.toHaveBeenCalled();
  });

  it('waits for an answer for 15 seconds at most', async () => {
    await signOutHere();
    expect(h.signOut).toHaveBeenCalledWith({ fetchOptions: { timeout: 15_000 } });
  });

  it('forgets the page that the person asked for before the end of the set-up', async () => {
    keepAskedPage('/rules');
    await signOutHere();
    expect(takeAskedPage()).toBe('/');
  });

  it('forgets the login of an ads platform that this person started', async () => {
    rememberLogin({ state: 'a'.repeat(32), platform: 'google', again: false, told: true });
    await signOutHere();
    expect(startedLogin()).toBeNull();
  });

  it('takes the unsent message away, so the next person does not find it', async () => {
    refused();
    keepDraft('A question of the person before');
    await signOutHere();
    expect(takeDraft()).toBeNull();
  });
});
