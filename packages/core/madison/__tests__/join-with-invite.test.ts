import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ withWorkspace: vi.fn() }));
vi.mock('../../db/client', () => ({
  // The invite of the link, as `madison_invite_by_token` gives it.
  getDb: () => ({
    execute: async () => ({
      rows: [{ id: 'i1', workspace_id: 'team', email: 'pam@example.org', status: 'pending', expired: false }],
    }),
  }),
  withWorkspace: h.withWorkspace,
}));

import { WorkspaceDeletedError } from '../../db/workspace-deleted';
import { joinWithInvite } from '../members/join';
import { MembersError } from '../members/members';

const PAM = { id: 'u-pam', email: 'pam@example.org', emailVerified: true };
const join = () => joinWithInvite('a'.repeat(64), PAM, { link: true }).catch((error: unknown) => error);

beforeEach(() => void h.withWorkspace.mockReset());

it('says of a workspace that is being deleted that the link is no good, and holds the lock that its delete waits for', async () => {
  h.withWorkspace.mockRejectedValue(new Error('Failed query', { cause: new WorkspaceDeletedError() }));
  const problem = await join();
  expect(problem).toBeInstanceOf(MembersError);
  expect(problem).toMatchObject({ problem: 'not-found' });
  // `{ deleting: true }` as the fourth argument would take no lock.
  expect(h.withWorkspace.mock.calls[0]).toHaveLength(2);
});

it('passes on any other failure', async () => {
  const away = new Error('the database is away');
  h.withWorkspace.mockRejectedValue(away);
  expect(await join()).toBe(away);
});
