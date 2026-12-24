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
 *   stays when the chat is deleted for good.
 * - `rules.stopped`: a person pressed "Stop all automatic rules" (how many rules are paused and still on, with their ids up to a limit, and
 *   `sure`: whether Madison knows that it saw all rules).
 * - `limits.*`: what staff, the CPU guard or the kill switch did to a workspace's limits (packages/core/limits, its admin page).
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
  'ad_change.decided',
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
  if (!(AUDIT_ACTIONS as readonly string[]).includes(entry.action)) throw new Error(`recordAudit: unknown action ${entry.action}`);
  await db.insert(madisonAudit).values({
    workspaceId: entry.workspaceId,
    action: entry.action,
    actorUserId: entry.actorUserId,
    detail: entry.detail ?? null,
  });
}
