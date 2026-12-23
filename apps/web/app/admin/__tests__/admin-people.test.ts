import { beforeAll, expect, it } from 'vitest';

import { type Database, madisonAuthAccounts, madisonAuthUsers, madisonMembers, madisonWorkspaces } from '@madison/core/db';
import { listAdminPeople } from '@madison/core/madison/cloud/admin-people';
import { countGoogleOnly } from '@madison/core/madison/cloud/zernio-join';

import { createTestDatabase } from '@/libs/auth/__tests__/sign-in-harness';

let db: Database;
const at = new Date('2026-12-21T10:00:00Z');
const times = { createdAt: at, updatedAt: at };

beforeAll(async () => {
  db = await createTestDatabase();
  for (const id of ['acme', 'beta']) await db.insert(madisonWorkspaces).values({ id, name: id, slug: id, ...times });
  // True only with both: a Google login, and the mark that it sets.
  for (const [id, workspace, verified, logins] of [
    ['google', 'acme', true, ['google']],
    ['both', 'acme', true, ['zernio', 'google']],
    ['moved', 'acme', false, ['google', 'zernio']],
    ['older', 'acme', true, ['zernio']],
    ['none', 'beta', false, []],
  ] as const) {
    await db.insert(madisonAuthUsers).values({ id, name: id, email: `${id}@example.org`, emailVerified: verified, ...times });
    await db.insert(madisonMembers).values({ id: `m-${id}`, organizationId: workspace, userId: id, role: 'member', ...times });
    for (const providerId of logins)
      await db
        .insert(madisonAuthAccounts)
        .values({ id: `${id}-${providerId}`, accountId: `${id}-${providerId}`, providerId, userId: id, ...times });
  }
}, 30_000);

it('gives the people of each workspace, how they log in, and who logged in with Google with this address', async () => {
  const people = await listAdminPeople(db, ['acme', 'beta']);
  expect(people.get('acme')!.map(({ userId, signedInWithGoogle, signIns }) => [userId, signedInWithGoogle, signIns])).toEqual([
    ['both', true, ['google', 'zernio']],
    ['google', true, ['google']],
    ['moved', false, ['google', 'zernio']],
    ['older', false, ['zernio']],
  ]);
  expect(people.get('beta')).toMatchObject([{ email: 'none@example.org', role: 'member', signedInWithGoogle: false, signIns: [] }]);
  expect([...(await listAdminPeople(db, ['beta'])).keys()]).toEqual(['beta']);
  expect((await listAdminPeople(db, [])).size).toBe(0);
});

it('counts the people with a Google login and no Zernio login', async () => {
  expect(await countGoogleOnly(db)).toBe(1);
});
