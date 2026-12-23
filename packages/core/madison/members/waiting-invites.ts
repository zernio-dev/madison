import { type SQL, sql } from 'drizzle-orm';

import { INVITE_ID_PATTERN } from './members';

// The invites that the page /join offers (apps/web/libs/join.ts). With the link of an invite: that one (`inviteOfLink`). Without it:
// the invites that wait for a user with the mark `email_verified` (`waitingInvites`), also at the sign-in (cloud/sign-up.ts). Any other person needs the link.

/** An open invite for a person's own address, as the offer shows it. The inviter's address is there on purpose: anybody can name a workspace after a company. */
export interface WaitingInvite {
  id: string;
  workspaceName: string;
  inviterName: string;
  /** Null when the inviter has no such mark. */
  inviterEmail: string | null;
  role: string;
}

export type RunsStatements = { execute: (query: SQL) => PromiseLike<{ rows: unknown[] }> };

/**
 * The invites that wait for this person, newest first (migration 0022, which reads the address from the person's own row, and gives
 * nothing for a person without the mark `email_verified`). Without the mark, of the person or the inviter, the invite opens with its link.
 */
export async function waitingInvites(db: RunsStatements, userId: string): Promise<WaitingInvite[]> {
  const { rows } = await db.execute(
    sql`select i.id, left(i.workspace_name, 80) as workspace_name, left(i.inviter_name, 80) as inviter_name, i.inviter_email, i.role,
        exists (select 1 from public.madison_auth_users b where b.email = i.inviter_email and b.email_verified) as known
      from public.madison_invites_of_person(${userId}) i`,
  );
  type Row = Record<'id' | 'workspace_name' | 'inviter_name' | 'inviter_email' | 'role', string> & { known: boolean };
  const known = (rows as Row[]).filter((row) => row.known);
  return known.map((row) => ({
    id: row.id,
    workspaceName: row.workspace_name,
    inviterName: row.inviter_name,
    inviterEmail: row.inviter_email,
    role: row.role ?? 'member',
  }));
}

/**
 * The invite of a link that this person opened, by its id (`inviteIdOf` of the token), when it is open and for their address. Null for
 * any other: also for a member of its workspace. `open` reads in the invite's workspace, as row-level security asks.
 */
export async function inviteOfLink(
  db: RunsStatements,
  { inviteId, person }: { inviteId: string; person: { id: string; email: string } },
  open: <T>(workspaceId: string, run: (db: RunsStatements) => Promise<T>) => Promise<T>,
): Promise<WaitingInvite | null> {
  if (!INVITE_ID_PATTERN.test(inviteId)) return null;
  const { rows } = await db.execute(sql`select workspace_id, email from public.madison_invite_by_token(${inviteId})`);
  const found = rows[0] as { workspace_id: string; email: string } | undefined;
  const email = person.email.trim().toLowerCase();
  if (found?.email !== email) return null;
  return open(found.workspace_id, async (tx) => {
    const { rows: invites } = await tx.execute(
      sql`select left(coalesce(nullif(s.settings->'workspace'->>'name', ''), w.name), 80) as workspace_name, left(b.name, 80) as inviter_name,
          case when b.email_verified then b.email end as inviter_email, i.role
        from madison_invites i
        join madison_workspaces w on w.id = i.workspace_id and w.status <> 'deleting'
        join madison_auth_users b on b.id = i.inviter_id
        left join madison_workspace_settings s on s.workspace_id = i.workspace_id
        where i.id = ${inviteId} and i.workspace_id = ${found.workspace_id} and i.email = ${email}
          and i.status = 'pending' and i.expires_at > (now() at time zone 'utc')
          and not exists (select 1 from madison_members m where m.workspace_id = i.workspace_id and m.user_id = ${person.id})`,
    );
    const row = invites[0] as
      | { workspace_name: string; inviter_name: string; inviter_email: string | null; role: string | null }
      | undefined;
    if (!row) return null;
    return {
      id: inviteId,
      workspaceName: row.workspace_name,
      inviterName: row.inviter_name,
      inviterEmail: row.inviter_email,
      role: row.role ?? 'member',
    };
  });
}
