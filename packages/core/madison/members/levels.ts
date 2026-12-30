import type { MadisonMemberRole } from '../../db/schema/madison-tenancy';

/**
 * The access levels of the people of a hosted workspace. A workspace has one owner. Each teammate has one level, which the owner sets.
 * Everybody reads everything. No database in this file: the pages use it too.
 *
 * The role `member` is from before the levels, and means Chat. `admin` is a role of better-auth that Madison gives to nobody: Chat too.
 */
export const ACCESS_LEVELS = ['view', 'chat', 'approve'] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];
/** What a level gives next to reading: `chat` for all that asks Madison or changes shared things, `approve` for staged ad changes. */
export type Right = Exclude<AccessLevel, 'view'>;
type TeammateRole = Extract<MadisonMemberRole, 'viewer' | 'member' | 'approver'>;

export const ROLE_OF_LEVEL: Record<AccessLevel, TeammateRole> = { view: 'viewer', chat: 'member', approve: 'approver' };

const LEVEL_OF_ROLE: Record<MadisonMemberRole, AccessLevel> = {
  owner: 'approve',
  approver: 'approve',
  admin: 'chat',
  member: 'chat',
  viewer: 'view',
};

/** The level of a role. A role that this version does not know, as after a step back from a newer one, only reads. */
export const levelOf = (role: string): AccessLevel =>
  Object.hasOwn(LEVEL_OF_ROLE, role) ? LEVEL_OF_ROLE[role as MadisonMemberRole] : 'view';

/** Whether a role has a right. No role (null: not in the workspace) has none. */
export function hasRight(role: string | null | undefined, right: Right): boolean {
  if (!role) return false;
  const level = levelOf(role);
  return level === 'approve' || level === right;
}

/** Every right of a role, or null for no role. The workspace object reads it: that Worker file imports nothing of the core. */
export const rightsOf = (role: string | null): Record<Right, boolean> | null =>
  role === null ? null : { chat: hasRight(role, 'chat'), approve: hasRight(role, 'approve') };
