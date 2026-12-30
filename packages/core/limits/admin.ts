/**
 * The staff tools: suspend or resume a workspace, set its own caps, flag it and clear
 * the flag. A workspace's people may change their own model token cap. Every change writes one audit row with it, in
 * the same transaction (`LimitsRepository.apply`), so no change is left without its row.
 *
 * Who may call these is the caller's check: the admin page checks staff (apps/web/libs/auth/cloud-staff.ts), Settings
 * checks the person's role in the workspace.
 */
import { type CapOverrides, parseOverrides, USER_CAP_NAMES, WORKSPACE_CAP_NAMES, type WorkspaceCapName } from './policy';
import type { WorkspaceStatus } from './enforce';

/** The audit rows of all workspaces together (the kill switch) use this as their workspace id. No workspace has it: ids start with a letter or digit. */
export const GLOBAL_AUDIT_SCOPE = '_global';

export const LIMITS_AUDIT_ACTIONS = [
  'limits.suspended',
  'limits.resumed',
  'limits.caps_set',
  'limits.flagged',
  'limits.flag_cleared',
  'limits.kill_switch_on',
  // Very high use of one workspace, before a safety cap and at it (staff-alert.ts).
  'limits.high_use',
  'limits.cap_reached',
  // A request from Zernio's own admin (staff-request.ts), next to the row of its change.
  'limits.staff_request',
  // The stop of the whole service (service-stop.ts), under `_global`.
  'limits.service_stopped',
  'limits.service_started',
] as const;
export type LimitsAuditAction = (typeof LIMITS_AUDIT_ACTIONS)[number];

export type AuditEntry = {
  workspaceId: string;
  action: LimitsAuditAction;
  /** The person; null for Madison herself (the CPU guard, the kill switch). */
  actorUserId: string | null;
  /** No secret and no message text. */
  detail?: Record<string, unknown>;
  /** When it happened; now when unset. */
  at?: Date;
};

/** The audit log (`madison_audit`, pg.ts). Another log can take its place behind this interface. */
export interface AuditLog {
  record(entry: AuditEntry): Promise<void>;
  /** Whether a row of `action` for `workspaceId` was written at `since` or later. */
  recordedSince(workspaceId: string, action: LimitsAuditAction, since: Date): Promise<boolean>;
}

export type WorkspaceLimitsRecord = {
  workspaceId: string;
  status: WorkspaceStatus;
  overrides: CapOverrides;
  flaggedAt: Date | null;
  flagReason: string | null;
};

export type LimitsChange =
  | { kind: 'status'; status: 'active' | 'suspended' }
  /**
   * `replace`: the overrides become `set`. Else `set` is merged into the stored ones and `clear` removed from them. The
   * repository reads the stored ones in the same transaction (`nextOverrides`), so two changes at once lose neither, and
   * it adds `before` and `after` to the audit row's detail.
   */
  | { kind: 'caps'; set: CapOverrides; clear: WorkspaceCapName[]; replace: boolean }
  | { kind: 'flag'; flag: { at: Date; reason: string } | null };

/** The overrides after a `caps` change, from the ones stored when it is applied. */
export function nextOverrides(before: CapOverrides, change: Extract<LimitsChange, { kind: 'caps' }>): CapOverrides {
  const after: CapOverrides = change.replace ? { ...change.set } : { ...before, ...change.set };
  for (const name of change.clear) delete after[name];
  return after;
}

export interface LimitsRepository {
  /** The workspace's status, overrides and flag; null when there is no such workspace. */
  read(workspaceId: string): Promise<WorkspaceLimitsRecord | null>;
  /** Makes the change and writes `audit` in one transaction. A workspace that is being deleted gets the row of a `status` change only. */
  apply(workspaceId: string, change: LimitsChange, audit: AuditEntry): Promise<void>;
}

export type LimitsActionErrorCode = 'no_workspace' | 'deleting' | 'not_settable' | 'no_reason';

/** A staff or member action that cannot be done. `code` says which, for a fixed message on a page. */
export class LimitsActionError extends Error {
  override name = 'LimitsActionError';
  constructor(
    readonly code: LimitsActionErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const REASON_MAX = 500;

function cleanReason(reason: string | undefined): string | undefined {
  const text = reason?.trim().slice(0, REASON_MAX);
  return text ? text : undefined;
}

async function mustRead(repo: LimitsRepository, workspaceId: string): Promise<WorkspaceLimitsRecord> {
  const record = await repo.read(workspaceId);
  if (!record) throw new LimitsActionError('no_workspace', 'No such workspace');
  return record;
}

type StaffAction = { workspaceId: string; actorUserId: string; reason?: string };

/** Also of a workspace whose delete began or ended: its status stays, and the audit row decides about its owner's next free one (cloud/new-workspace.ts). */
export async function suspendWorkspace(repo: LimitsRepository, { workspaceId, actorUserId, reason }: StaffAction): Promise<void> {
  const record = await mustRead(repo, workspaceId);
  if (record.status === 'suspended') return;
  await repo.apply(
    workspaceId,
    { kind: 'status', status: 'suspended' },
    { workspaceId, action: 'limits.suspended', actorUserId, detail: { reason: cleanReason(reason) } },
  );
}

export async function resumeWorkspace(repo: LimitsRepository, { workspaceId, actorUserId, reason }: StaffAction): Promise<void> {
  const record = await mustRead(repo, workspaceId);
  if (record.status !== 'suspended' && record.status !== 'deleting') return;
  await repo.apply(
    workspaceId,
    { kind: 'status', status: 'active' },
    { workspaceId, action: 'limits.resumed', actorUserId, detail: { reason: cleanReason(reason) } },
  );
}

/**
 * Staff: changes the workspace's own caps. `caps` are the caps that change; `clear` the ones that go back to the install's.
 * The others stay as stored when the change lands, so a save does not undo a change that someone else made meanwhile.
 */
export async function setWorkspaceCaps(
  repo: LimitsRepository,
  { workspaceId, actorUserId, caps, clear = [], reason }: StaffAction & { caps: unknown; clear?: readonly string[] },
): Promise<void> {
  const set = parseOverrides(caps);
  for (const name of clear)
    if (!(WORKSPACE_CAP_NAMES as readonly string[]).includes(name))
      throw new LimitsActionError('not_settable', `${name} cannot be set for one workspace`);
  await mustRead(repo, workspaceId);
  await repo.apply(
    workspaceId,
    { kind: 'caps', set, clear: clear as WorkspaceCapName[], replace: false },
    { workspaceId, action: 'limits.caps_set', actorUserId, detail: { reason: cleanReason(reason) } },
  );
}

/**
 * A person of the workspace: sets the caps that are theirs to set (`USER_CAP_NAMES`, the model token cap), and keeps the
 * other overrides. `null` for a cap puts it back to the install's.
 */
export async function setUserCaps(
  repo: LimitsRepository,
  { workspaceId, actorUserId, caps }: { workspaceId: string; actorUserId: string; caps: Record<string, number | null> },
): Promise<void> {
  const cleared = Object.keys(caps).filter((name) => caps[name] === null);
  const set = parseOverrides(Object.fromEntries(Object.entries(caps).filter(([, value]) => value !== null)), USER_CAP_NAMES);
  for (const name of cleared)
    if (!(USER_CAP_NAMES as readonly string[]).includes(name))
      throw new LimitsActionError('not_settable', `${name} cannot be set for one workspace`);
  await mustRead(repo, workspaceId);
  await repo.apply(
    workspaceId,
    { kind: 'caps', set, clear: cleared as WorkspaceCapName[], replace: false },
    { workspaceId, action: 'limits.caps_set', actorUserId },
  );
}

/** The CPU guard (actor null) or staff: marks the workspace for a look. It keeps working; staff decide. */
export async function flagWorkspace(
  repo: LimitsRepository,
  { workspaceId, actorUserId, reason, at = new Date() }: { workspaceId: string; actorUserId: string | null; reason: string; at?: Date },
): Promise<void> {
  await mustRead(repo, workspaceId);
  const text = cleanReason(reason) ?? 'flagged';
  await repo.apply(
    workspaceId,
    { kind: 'flag', flag: { at, reason: text } },
    { workspaceId, action: 'limits.flagged', actorUserId, detail: { reason: text } },
  );
}

export async function clearFlag(repo: LimitsRepository, { workspaceId, actorUserId, reason }: StaffAction): Promise<void> {
  const record = await mustRead(repo, workspaceId);
  if (!record.flaggedAt) return;
  await repo.apply(
    workspaceId,
    { kind: 'flag', flag: null },
    { workspaceId, action: 'limits.flag_cleared', actorUserId, detail: { was: record.flagReason, reason: cleanReason(reason) } },
  );
}
