import { and, eq } from 'drizzle-orm';
import { madisonSecrets } from '../../db/schema/madison-secrets';
import { NO_WORKSPACE_ID, OWNER_OPEN } from '../repositories/secrets.repository';
import type { MadisonDb } from '../types';
import { olderKeyNames, resealed, sealKeys, SealError } from './seal';

type Env = Record<string, string | undefined>;

/** What a rotation did in one workspace. Names only: never a value, sealed or open. */
export interface RotationResult {
  workspaceId: string;
  /** Sealed again with MADISON_SECRET_KEY (or, in a dry run, that would be). */
  resealed: string[];
  /** Already sealed with it. */
  current: string[];
  /** Did not open with the keys set: these stay as they are, and are lost once their key is removed. */
  unreadable: string[];
  /**
   * Changed by someone else between the read and the write, so not sealed again here: a web app that still ran with the
   * old key may have stored it. A second run looks at them again.
   */
  changed: string[];
}

/** The keys a rotation needs, or an error that says what to set. Gives the older keys' names, never a value. */
export function rotationKeys(env: Env) {
  const keys = sealKeys(env);
  if (!keys) throw new SealError('a rotation needs MADISON_SECRET_KEY: set the new key there, and the old one in MADISON_SECRET_KEY_V1');
  // A malformed older key opens nothing: the rows it sealed would read as unreadable, and the report could not be trusted.
  if (keys.malformed.length > 0)
    throw new SealError(`${keys.malformed.join(', ')} must be 64 characters, 0-9 and a-f: fix or remove it, then run this again`);
  return { keys, older: olderKeyNames(keys) };
}

/**
 * Seals every stored secret of one workspace again with MADISON_SECRET_KEY. Run it in that workspace
 * (`withWorkspace`), so row-level security shows its rows only. A row that changed since it was read is left to its new
 * value, and listed in `changed`. `dryRun` reads and counts, and writes nothing.
 */
export async function resealWorkspaceSecrets(
  db: MadisonDb,
  workspaceId: string,
  env: Env,
  { dryRun = false }: { dryRun?: boolean } = {},
): Promise<RotationResult> {
  const { keys } = rotationKeys(env);
  const t = madisonSecrets;
  const rows = await db.select({ name: t.name, sealed: t.sealed }).from(t).where(eq(t.workspaceId, workspaceId)).orderBy(t.name);
  const result: RotationResult = { workspaceId, resealed: [], current: [], unreadable: [], changed: [] };
  for (const row of rows) {
    if (row.name === OWNER_OPEN) continue;
    let next: string | null;
    try {
      next = resealed(row.sealed, { keys, purpose: `${workspaceId}/${row.name}` });
    } catch (error) {
      if (!(error instanceof SealError)) throw error;
      result.unreadable.push(row.name);
      continue;
    }
    if (next === null) {
      result.current.push(row.name);
      continue;
    }
    if (dryRun) {
      result.resealed.push(row.name);
      continue;
    }
    // The same value under a new seal: no audit row, as the key did not change.
    const written = await db
      .update(t)
      .set({ sealed: next })
      .where(and(eq(t.workspaceId, workspaceId), eq(t.name, row.name), eq(t.sealed, row.sealed)))
      .returning({ name: t.name });
    (written.length > 0 ? result.resealed : result.changed).push(row.name);
  }
  return result;
}

/** The workspaces that have stored secrets, for a self-hosted install: it may hold rows of an earlier `workspace.id`. */
export async function secretWorkspaceIds(db: MadisonDb): Promise<string[]> {
  const rows = await db
    .select({ workspaceId: madisonSecrets.workspaceId })
    .from(madisonSecrets)
    .groupBy(madisonSecrets.workspaceId)
    .orderBy(madisonSecrets.workspaceId);
  return rows.map((row) => row.workspaceId).filter((id) => id !== NO_WORKSPACE_ID);
}
