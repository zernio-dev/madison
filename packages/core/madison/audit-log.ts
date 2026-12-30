import { madisonAudit } from '../db/schema/madison-tenancy';
import type { MadisonQueries } from './types';

/**
 * Who did what to a workspace, in `madison_audit`: one row per action, in both kinds of install. It is the record a person
 * or staff reads after the fact, so a row names the action, the person and a few plain facts, never a secret or a message.
 *
 * - `workspace.adopted`: a hosted Madison took over an older one's rows as this workspace (cloud/adopt.ts).
 * - `workspace.export_started` (hosted only), `workspace.exported`, `workspace.deleted`: workspace-exit/. The row of a delete outlives the workspace on purpose, and so do
 *   the `limits.*` rows: a delete keeps them.
 * - `key.changed`, `key.removed`: a key of the workspace was saved or removed (secrets.repository.ts). The self-hosted key code
 *   names no person (its install has one); in a hosted Madison the row names the person of the request (`withMadisonRequest`)
 *   unless the caller passes another `actorUserId`.
 * - `key.checked` (hosted only): Madison asked a provider about a key that a person gave (setup/cloud-keys.ts, which counts them).
 * - `member.*`: who joins, leaves or changes role (the members of a hosted workspace).
 * - `ad_change.decided`: a person confirmed or rejected an ad change that a chat staged, in both kinds of install (the change id, the chat id,
 *   the decision and Zernio's status; app/api/ad-changes). A confirm that was sent also has its `outcome`, and the name, the ids and the
 *   old and new values of the change, up to a limit (chat/pushed-changes.ts). It is the record of what changed in the ad account, so it
 *   stays when the chat is deleted for good. A long write is `in_progress` there, with the id of its job. Changes that a person confirmed
 *   together have their `batchId`, and their rows are there before anything is sent; `waits`: Madison sends it after others of its ad account.
 * - `ad_change.started`: Madison gave a change that waited to Zernio (`confirmId` is the row of the confirm). No person did it.
 * - `ad_change.ended`: what came of such a confirm later, read from Zernio (chat/confirmed-changes.ts): `confirmId` is the row of the confirm,
 *   and a failure has its reason in words for a person. No person did it.
 * - `ad_change.dismissed`: a person took a failed or unknown confirm out of the list. It changes nothing in the ad account.
 * - `rules.stopped`: a person stopped all automatic rules, with the button or before an uninstall (`from: command`) (how many rules are paused and still on, with their ids up to a limit, and
 *   `sure`: whether Madison knows that it saw all rules).
 * - `limits.*`: what staff, the CPU guard or the kill switch did to a workspace's limits, and the alerts of very high use (packages/core/limits, its admin page).
 *   The kill switch's rows have the workspace id `_global`, which no workspace has.
 */
export const AUDIT_ACTIONS = [
  'workspace.export_started',
  'workspace.exported',
  'workspace.deleted',
  'workspace.adopted',
  'key.changed',
  'key.removed',
  'key.checked',
  'settings.changed',
  'member.invited',
  'member.joined',
  'member.removed',
  'member.role_changed',
  'member.sign_in_added',
  'limits.suspended',
  'limits.resumed',
  'limits.caps_set',
  'limits.flagged',
  'limits.flag_cleared',
  'limits.kill_switch_on',
  'limits.high_use',
  'limits.cap_reached',
  'limits.staff_request',
  'ad_change.decided',
  'ad_change.started',
  'ad_change.ended',
  'ad_change.dismissed',
  'rules.stopped',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** A plain fact of a row: a name, a count, a switch; counts by name (the rows a delete removed, by table); or the change of `ad_change.decided`. */
type AuditValue = string | number | boolean | null | Readonly<Record<string, unknown>>;
export type AuditDetail = Readonly<Record<string, AuditValue>>;

export type AuditEntry = {
  workspaceId: string;
  action: AuditAction;
  /** The person (`madison_auth_users.id`); null for Madison herself (a job, the scheduler). */
  actorUserId: string | null;
  detail?: AuditDetail;
};

/** Adds one row. Awaited by the caller: an action whose row cannot be written fails with it. */
export async function recordAudit(db: Pick<MadisonQueries, 'insert'>, entry: AuditEntry): Promise<void> {
  const row = rowOf(entry);
  await db.insert(madisonAudit).values(row);
}

function rowOf({ workspaceId, action, actorUserId, detail }: AuditEntry) {
  if (!(AUDIT_ACTIONS as readonly string[]).includes(action)) throw new Error(`recordAudit: unknown action ${action}`);
  return { workspaceId, action, actorUserId, detail: detail ?? null };
}

/** So many rows go in one statement: one row can have 100 KB of values. */
const ROWS_AT_ONCE = 25;

/** Adds rows, in this order. In a transaction it is all of them or none. */
export async function recordAudits(db: Pick<MadisonQueries, 'insert'>, entries: readonly AuditEntry[]): Promise<void> {
  const rows = entries.map(rowOf);
  for (let at = 0; at < rows.length; at += ROWS_AT_ONCE) await db.insert(madisonAudit).values(rows.slice(at, at + ROWS_AT_ONCE));
}
