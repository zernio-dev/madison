'use client';

import { useQuery } from '@tanstack/react-query';

import { getJson } from '../paged-list';

export type Role = 'owner' | 'admin' | 'member';
/** `signedInWith`: only for an owner, and only where people can sign in with Zernio. */
export type Member = { userId: string; name: string; email: string; role: Role; signedInWith?: string[] };
export type Invite = { id: string; email: string; expiresAt: string };
/** `you`: the role of the signed-in person; `me`: their user id. */
export type People = { you: Role; me: string; members: Member[]; invites: Invite[] };

export const PEOPLE_KEY = ['madison-workspace-people'];

/**
 * The people of the hosted workspace of the signed-in person (`GET /api/workspace/members`). One query for every panel. `enabled`
 * false reads nothing: a self-hosted Madison has no members.
 */
export const useWorkspacePeople = ({ enabled = true }: { enabled?: boolean } = {}) =>
  useQuery({ queryKey: PEOPLE_KEY, queryFn: () => getJson<People>('/api/workspace/members'), retry: false, enabled });

/** The owners of the workspace, the signed-in person first when they are one. */
export const ownersOf = (people: People): Member[] =>
  people.members.filter(({ role }) => role === 'owner').sort((a, b) => Number(b.userId === people.me) - Number(a.userId === people.me));
