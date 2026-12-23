import { createHash } from 'node:crypto';

import { z } from 'zod';

import { activeWorkspaceId } from '../active-workspace';
import { deleteSecret, findSecret, NO_WORKSPACE_ID, OWNER_OPEN, putSecretOnce } from '../repositories/secrets.repository';
import type { MadisonDb } from '../types';
import { type InstallRow, readRow, sealRow, type Settings } from './install-rows';

/**
 * Whose install this is: the Zernio user id of the one owner of a self-hosted Madison. It is written one time, by the first person who
 * connects, and nothing in the app writes over it (scripts/new-owner, which the person who runs the computer starts, takes it away). So a second Zernio account never becomes the owner: not later, and not in a
 * race at the first start, where the database lets one of the two writes through.
 */
const OWNER: InstallRow<{ zernioUserId: string }> = {
  name: 'zernio-owner',
  schema: z.object({ zernioUserId: z.string().min(1).max(200) }),
};

export type InstallOwner = { state: 'none' } | { state: 'unreadable' } | { state: 'known'; zernioUserId: string };

export async function readInstallOwner(db: MadisonDb, workspaceId: string, settings: Settings): Promise<InstallOwner> {
  const row = await readRow(db, OWNER, workspaceId, settings);
  return row.state === 'read' ? { state: 'known', zernioUserId: row.value.zernioUserId } : { state: row.state };
}

/**
 * Makes this Zernio user the owner when the install has none. True when they are the owner now, first or not. Only under the lock of the
 * login and after `sameInstall`: scripts/new-owner can have run since the caller looked. The caller decides before this whether an install with no owner may take one: an install with data and a key that it cannot read may not.
 */
export async function claimInstall(
  db: MadisonDb,
  { workspaceId, zernioUserId }: { workspaceId: string; zernioUserId: string },
  settings: Settings,
): Promise<boolean> {
  const value = OWNER.schema.parse({ zernioUserId });
  const row = { workspaceId, name: OWNER.name };
  if (await putSecretOnce(db, { ...row, sealed: sealRow(value, row, settings), last4: '' })) return true;
  const owner = await readInstallOwner(db, workspaceId, settings);
  return owner.state === 'known' && owner.zernioUserId === zernioUserId;
}

/** The two places of the row that scripts/new-owner.sql writes: of this company folder, or of none (`*`). */
const openRows = () => [activeWorkspaceId(), NO_WORKSPACE_ID].map((workspaceId) => ({ workspaceId, name: OWNER_OPEN }));

/** Which run of scripts/new-owner this install waits for a new owner of, or '' when it waits for none. Each run writes a text of its own. */
async function readTakeover(db: MadisonDb): Promise<string> {
  const rows = [];
  for (const row of openRows()) rows.push((await findSecret(db, row))?.sealed ?? '');
  return rows.join('');
}

/** Whether scripts/new-owner ran, and nobody signed in since: the next person is the owner, as at a new install, and finds the data. */
export const waitsForNewOwner = async (db: MadisonDb): Promise<boolean> => (await readTakeover(db)) !== '';

/**
 * What decides who may connect, as it was at one moment. Whoever changes it looks BEFORE they ask Zernio or read a session, and once more
 * under the lock of the login (`sameInstall`): scripts/new-owner, or another person, can have come in between.
 */
export interface InstallLook {
  takeover: string;
  /** Changes with the takeover, the owner and the typed key. */
  mark: string;
}

export async function lookAtInstall(db: MadisonDb): Promise<InstallLook> {
  const takeover = await readTakeover(db);
  const rows = [];
  for (const name of [OWNER.name, 'zernio-api-key']) {
    rows.push((await findSecret(db, { workspaceId: activeWorkspaceId(), name }))?.sealed ?? null);
  }
  return {
    takeover,
    mark: createHash('sha256')
      .update(JSON.stringify([takeover, ...rows]))
      .digest('base64url'),
  };
}

export const sameInstall = async (db: MadisonDb, seen: InstallLook): Promise<boolean> => (await lookAtInstall(db)).mark === seen.mark;

/** Somebody took the install over, with a login or a key: it does not wait any more. */
export async function newOwnerCame(db: MadisonDb): Promise<void> {
  for (const row of openRows()) await deleteSecret(db, row);
}
