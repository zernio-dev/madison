import type { ZodType } from 'zod';

import { findSecret } from '../repositories/secrets.repository';
import { seal, sealKeys, SealError, type SealKeys, unseal } from '../secrets/seal';
import type { MadisonDb } from '../types';

/** The settings that hold MADISON_SECRET_KEY. */
export type Settings = Record<string, string | undefined>;

/** One sealed JSON value of a self-hosted install, in `madison_secrets`. Its purpose is the one that a key rotation expects. */
export interface InstallRow<T> {
  name: string;
  schema: ZodType<T>;
}

const purposeOf = (workspaceId: string, name: string) => `${workspaceId}/${name}`;

function keysOf(settings: Settings): SealKeys {
  const keys = sealKeys(settings);
  if (!keys) throw new SealError('MADISON_SECRET_KEY is not set');
  return keys;
}

export const sealRow = (value: unknown, { workspaceId, name }: { workspaceId: string; name: string }, settings: Settings): string =>
  seal(JSON.stringify(value), { keys: keysOf(settings), purpose: purposeOf(workspaceId, name) });

/** Null for a text that this MADISON_SECRET_KEY does not open, or that has another form. */
export function openRow<T>(sealed: string, { name, schema }: InstallRow<T>, workspaceId: string, settings: Settings): T | null {
  try {
    const parsed = schema.safeParse(JSON.parse(unseal(sealed, { keys: keysOf(settings), purpose: purposeOf(workspaceId, name) })));
    return parsed.success ? parsed.data : null;
  } catch (error) {
    if (error instanceof SealError || error instanceof SyntaxError) return null;
    throw error;
  }
}

export type ReadRow<T> = { state: 'none' } | { state: 'unreadable'; sealed: string } | { state: 'read'; value: T; sealed: string };

/**
 * Reads one row. `unreadable`: there is a row, and it does not open with this MADISON_SECRET_KEY, or it has another form. That is
 * not `none`: the install has a value that nobody can read now, which is not an empty install.
 */
export async function readRow<T>(db: MadisonDb, kind: InstallRow<T>, workspaceId: string, settings: Settings): Promise<ReadRow<T>> {
  const row = await findSecret(db, { workspaceId, name: kind.name });
  if (!row) return { state: 'none' };
  const { sealed } = row;
  const value = openRow(sealed, kind, workspaceId, settings);
  return value === null ? { state: 'unreadable', sealed } : { state: 'read', value, sealed };
}
