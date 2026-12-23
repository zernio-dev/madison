import { NextResponse } from 'next/server';

import { getDb } from '@madison/core/db';
import { loadZernioKey } from '@madison/core/madison';
import { lookAtInstall } from '@madison/core/madison/zernio-login/install-owner';
import { switchToKey } from '@madison/core/madison/zernio-login/install-switch';

import { NO_STORE, readJsonBody, withApiErrors } from '@/libs/api/route';
import { endOtherSessions, refreshOwnerName } from '@/libs/auth';
import { requireSetupChange } from '@/libs/setup/require-setup-api';

export const maxDuration = 60;

/**
 * Stores the key that a person typed, in place of the one before or of the Zernio login, and signs every other browser out. No route of the page sends a key back, and none removes it:
 * the key is how the owner signs in (`libs/auth/local-auth.ts`), so a Madison without it would let nobody in.
 */
export const PUT = withApiErrors('setup/zernio-key', async (request: Request) => {
  // Before the session is read: scripts/new-owner ends every session, and this request can have come before it.
  const seen = await lookAtInstall(getDb());
  await requireSetupChange(request);
  const { canStore } = await loadZernioKey(getDb);
  const key = await switchToKey(getDb(), await readJsonBody(request), { canStore, settings: process.env, seen });
  // The key signs people in: a session that was made with the old one must not outlive it. This one stays.
  await endOtherSessions();
  // The new key can belong to another person: the name shows who it is now. A failure here never fails the change.
  await refreshOwnerName(getDb(), key);
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
});
