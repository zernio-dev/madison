'use client';

import { hasRight } from '@madison/core/madison/members/levels';
import { useQuery } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext, useMemo } from 'react';

import { getJson } from './paged-list';
import { AskOwner } from './settings/CloudKeysNotice';
import { PEOPLE_KEY, type People } from './settings/workspace-people';

/** What the signed-in person can do here. The server checks each of these again: this only decides what a page shows. */
export type Access = { canChat: boolean; canApprove: boolean; isOwner: boolean };

const EVERYTHING: Access = { canChat: true, canApprove: true, isOwner: true };
const AccessContext = createContext<Access>(EVERYTHING);

/** An owner can change a level while the page of a teammate is open. */
const READ_AGAIN_MS = 60_000;

/**
 * `role`: the role of the person in the workspace when the page was made, then the one that the server has now. Null on an install of
 * one person, who can do everything.
 */
export function AccessProvider({ role, children }: { role: string | null; children: ReactNode }) {
  const { data } = useQuery({
    queryKey: PEOPLE_KEY,
    queryFn: () => getJson<People>('/api/workspace/members'),
    retry: false,
    enabled: role !== null,
    refetchInterval: READ_AGAIN_MS,
    refetchOnWindowFocus: true,
  });
  const now = role === null ? null : (data?.you ?? role);
  const access = useMemo<Access>(
    () => (now === null ? EVERYTHING : { canChat: hasRight(now, 'chat'), canApprove: hasRight(now, 'approve'), isOwner: now === 'owner' }),
    [now],
  );
  return <AccessContext value={access}>{children}</AccessContext>;
}

export const useAccess = (): Access => useContext(AccessContext);

/** In the place of what a person's level does not give: whom to ask for it. */
export function AskForAccess({ to }: { to: string }) {
  return (
    <p role="note" className="break-words type-body-14 text-muted-foreground">
      <AskOwner to={to} />
    </p>
  );
}
