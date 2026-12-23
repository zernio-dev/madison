/**
 * Seals every stored key again with the current MADISON_SECRET_KEY, in every workspace:
 *
 *   pnpm rotate-keys               # a dry run: says what it would seal again, and writes nothing
 *   pnpm rotate-keys --apply       # does it
 *
 * To rotate: move the current value of MADISON_SECRET_KEY to MADISON_SECRET_KEY_V1, put a new one in MADISON_SECRET_KEY
 * (`openssl rand -hex 32`), deploy, and run this with `--apply`. Then run the dry run once more: remove the older key only
 * when it says that nothing is left to seal again. That second look also sees a key that a web app still on the old key
 * stored during the first. It also turns the seals of earlier versions (`v1`) into the envelope (`v2`). compose.yaml
 * passes MADISON_SECRET_KEY_V1 only; other hosts may set _V2 and up too.
 *
 * It prints names and counts, never a key. It needs DATABASE_URL. In a hosted Madison with many workspaces
 * (MADISON_MODE=cloud) it runs in each workspace, so row-level security shows it that workspace's rows only.
 */
import { getDb, withWorkspace } from '@madison/core/db/client';
import { madisonWorkspaces } from '@madison/core/db/schema/madison-tenancy';
import { activeWorkspaceId } from '@madison/core/madison/active-workspace';
import { cloudMode } from '@madison/core/madison/install-mode';
import { type RotationResult, resealWorkspaceSecrets, rotationKeys, secretWorkspaceIds } from '@madison/core/madison/secrets/rotate-keys';
import type { MadisonDb } from '@madison/core/madison/types';

type Env = Record<string, string | undefined>;

/**
 * The workspaces to rotate. Cloud: every workspace, whatever its status (a suspended one keeps its keys, and they must
 * open after the old key is gone). Self-hosted: its workspace and every other `workspace_id` that has stored keys, as
 * the rows of an earlier `workspace.id` stay in the table (no row-level security holds the install's login).
 */
export async function workspaceIds(env: Env, db: MadisonDb = getDb()): Promise<string[]> {
  if (cloudMode(env)) {
    const rows = await db.select({ id: madisonWorkspaces.id }).from(madisonWorkspaces).orderBy(madisonWorkspaces.id);
    return rows.map((row) => row.id);
  }
  return [...new Set([activeWorkspaceId(), ...(await secretWorkspaceIds(db))])].sort();
}

/** Runs the rotation and returns what it did in each workspace. */
export async function rotateKeys(env: Env, { dryRun }: { dryRun: boolean }): Promise<RotationResult[]> {
  rotationKeys(env);
  const results: RotationResult[] = [];
  for (const workspaceId of await workspaceIds(env))
    results.push(
      await withWorkspace(workspaceId, (db) => resealWorkspaceSecrets(db, workspaceId, env, { dryRun }), env, { deleting: true }),
    );
  return results;
}

/** The report: one line per workspace, then what to do next. Names and counts only. */
export function rotationReport(results: RotationResult[], older: string[], { dryRun }: { dryRun: boolean }): string[] {
  const lines = results.map(
    (r) =>
      `${r.workspaceId}: ${r.resealed.length} ${dryRun ? 'to seal again' : 'sealed again'}, ${r.current.length} current` +
      (r.changed.length > 0 ? `, ${r.changed.length} changed meanwhile (${r.changed.join(', ')})` : '') +
      (r.unreadable.length > 0 ? `, ${r.unreadable.length} that do not open (${r.unreadable.join(', ')})` : ''),
  );
  const left = results.some((r) => r.resealed.length > 0 || r.changed.length > 0);
  if (results.some((r) => r.unreadable.length > 0))
    lines.push(
      'Some keys do not open with the keys set: keep every older key until a person stores those keys again, or deletes those rows',
    );
  else if (!dryRun)
    lines.push('Now run the dry run again (pnpm rotate-keys): remove an older key only when it finds nothing to seal again');
  else if (left) lines.push('Dry run, nothing written. To write: pnpm rotate-keys --apply');
  else lines.push('Every stored key is sealed with MADISON_SECRET_KEY' + (older.length > 0 ? `: ${older.join(', ')} can be removed` : ''));
  return lines;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => !['--apply', '--dry-run'].includes(arg));
  if (unknown.length > 0) throw new Error(`Unknown argument ${unknown.join(' ')}: only --apply and --dry-run. Nothing was written`);
  const dryRun = !args.includes('--apply') || args.includes('--dry-run');
  const { older } = rotationKeys(process.env);
  for (const line of rotationReport(await rotateKeys(process.env, { dryRun }), older, { dryRun })) console.log(line);
}

if (process.argv[1]?.endsWith('rotate-keys.ts'))
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
