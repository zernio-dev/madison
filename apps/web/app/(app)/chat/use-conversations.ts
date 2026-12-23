'use client';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChatSession, ChatSessionsPage } from '@madison/core/madison';
import { toast } from '@/components/ui/sonner';
import { MADISON_QUERY_KEY } from '../paged-list';
import { deleteSession, listDeletedSessions, listSessions, purgeSession, renameSession, restoreSession } from './chat-api';
import type { LastTurn } from './chat-state';
import { readConversationId, writeConversationId } from './conversation-url';

const SESSIONS_KEY = [...MADISON_QUERY_KEY, 'chat', 'sessions'];
/** Under SESSIONS_KEY, so every change to the list refreshes Deleted too. */
const DELETED_KEY = [...SESSIONS_KEY, 'deleted'];
const UNTITLED = 'New chat';

/** The list refreshes this often while Madison is working somewhere, so the marks on the rows do not lag. */
const BUSY_REFETCH_MS = 5 * 1000;
const IDLE_REFETCH_MS = 30 * 1000;

export interface Conversation {
  id: string;
  title: string;
  status: ChatSession['status'];
  lastTurn: LastTurn;
  asks?: boolean;
  lastSeq: number;
  routineId: string | null;
  routineName: string | null;
  createdAt: string;
}

const toConversation = (session: ChatSession): Conversation => ({
  id: session.id,
  title: session.title ?? UNTITLED,
  status: session.status,
  lastTurn: session.lastTurn ?? null,
  asks: session.asks,
  lastSeq: session.lastSeq,
  routineId: session.routineId,
  routineName: session.routineName,
  createdAt: session.createdAt,
});
const anyWorking = (page: ChatSessionsPage | undefined) =>
  page?.items.some((one) => one.status === 'running' || one.status === 'queued') ?? false;

/**
 * The chats every staff member shares, newest activity first. The address names the selected one, so a reload keeps it;
 * nothing is selected until one is picked, started or linked to. Every write waits on madison-agentd, so the list
 * changes at the click and is put back if the write fails.
 */
export function useConversations() {
  const linked = readConversationId(useSearchParams());
  const [activeId, setActiveId] = useState<string | null>(linked);
  const [drafting, setDrafting] = useState(false);
  const listKey = [...SESSIONS_KEY, null];
  const queryClient = useQueryClient();
  const activate = (id: string | null) => {
    setActiveId(id);
    writeConversationId(id);
  };
  const sessions = useQuery({
    queryKey: listKey,
    queryFn: () => listSessions(),
    staleTime: 10 * 1000,
    retry: false,
    refetchInterval: (query) => (anyWorking(query.state.data) ? BUSY_REFETCH_MS : IDLE_REFETCH_MS),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });

  const edit = async (change: (items: ChatSession[]) => ChatSession[]) => {
    await queryClient.cancelQueries({ queryKey: listKey });
    const before = queryClient.getQueryData<ChatSessionsPage>(listKey);
    if (before) queryClient.setQueryData<ChatSessionsPage>(listKey, { ...before, items: change(before.items) });
    return { before };
  };
  const restore = (_error: Error, _variables: unknown, context: { before?: ChatSessionsPage } | undefined) => {
    if (context?.before) queryClient.setQueryData(listKey, context.before);
  };

  const rename = useMutation({
    mutationFn: renameSession,
    onMutate: ({ sessionId, title }) => edit((items) => items.map((one) => (one.id === sessionId ? { ...one, title } : one))),
    onError: restore,
    onSettled: refresh,
  });
  /**
   * Moves each conversation to Deleted; the ones that fail come back with the refresh, and a batch's error says how many.
   * The notice offers to undo it, which restores them.
   */
  const remove = useMutation({
    mutationFn: async (sessionIds: string[]) => {
      if (sessionIds.length === 1) return deleteSession(sessionIds[0]!);
      const results = await Promise.allSettled(sessionIds.map((sessionId) => deleteSession(sessionId)));
      const failed = results.filter((result) => result.status === 'rejected').length;
      if (failed > 0) throw new Error(`Madison couldn't delete ${failed} of ${sessionIds.length} conversations.`);
    },
    onMutate: (sessionIds) => {
      if (activeId && sessionIds.includes(activeId)) activate(null);
      return edit((items) => items.filter((one) => !sessionIds.includes(one.id)));
    },
    onSuccess: (_result, sessionIds) => {
      toast.success(sessionIds.length === 1 ? 'Moved to Deleted' : `${sessionIds.length} conversations moved to Deleted`, {
        action: { label: 'Undo', onClick: () => undo.mutate(sessionIds) },
      });
    },
    onError: restore,
    onSettled: refresh,
  });
  const undo = useMutation({
    mutationFn: async (sessionIds: string[]) => {
      const results = await Promise.allSettled(sessionIds.map((sessionId) => restoreSession(sessionId)));
      const failed = results.filter((result) => result.status === 'rejected').length;
      if (failed > 0) throw new Error(`Madison couldn't restore ${failed} of ${sessionIds.length} conversations. They are in Deleted.`);
    },
    onError: (error) => toast.error(error.message),
    onSettled: refresh,
  });
  const conversations = (sessions.data?.items ?? []).map(toConversation);

  return {
    conversations,
    /** Null until the list has loaded once. */
    listed: sessions.data ? conversations : null,
    activeId,
    drafting: activeId === null && drafting,
    error: (sessions.error ?? rename.error ?? remove.error)?.message ?? null,
    select: (id: string) => {
      setDrafting(false);
      activate(id);
    },
    refresh,
    /** Opens an empty chat at once; its first message creates it, so a chat left empty never reaches the shared list. */
    draft: () => {
      setDrafting(true);
      activate(null);
    },
    /** Lists the new chat in the full list, and among its routine's runs; runs not read yet are left to load it. */
    adopt: (session: ChatSession) => {
      for (const filter of session.routineId ? [null, session.routineId] : [null]) {
        const key = [...SESSIONS_KEY, filter];
        if (filter !== null && !queryClient.getQueryData(key)) continue;
        queryClient.setQueryData<ChatSessionsPage>(key, (page) =>
          page?.items.some((one) => one.id === session.id)
            ? page
            : { items: [session, ...(page?.items ?? [])], total: (page?.total ?? 0) + 1 },
        );
      }
      setDrafting(false);
      activate(session.id);
    },
    rename: (id: string, title: string) => {
      const trimmed = title.trim();
      if (trimmed) rename.mutate({ sessionId: id, title: trimmed });
    },
    remove: (ids: string[]) => remove.mutate(ids),
  };
}

/** The chats one routine's runs opened, newest activity first; read when the routine is opened in the sidebar. */
export function useRoutineRuns(routineId: string) {
  const runs = useQuery({
    queryKey: [...SESSIONS_KEY, routineId],
    queryFn: () => listSessions(routineId),
    staleTime: 10 * 1000,
    retry: false,
    refetchInterval: (query) => (anyWorking(query.state.data) ? BUSY_REFETCH_MS : IDLE_REFETCH_MS),
  });
  return { runs: runs.data?.items.map(toConversation) ?? null, failed: runs.isError, retry: () => void runs.refetch() };
}

/** The chats in Deleted, read while `open`; restoring one puts it back in the list, deleting one removes it for good. */
export function useDeletedConversations({ open }: { open: boolean }) {
  const queryClient = useQueryClient();
  const deleted = useQuery({ queryKey: DELETED_KEY, queryFn: () => listDeletedSessions(), enabled: open, staleTime: 0, retry: false });
  const refresh = () => queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
  const restore = useMutation({ mutationFn: (id: string) => restoreSession(id), onSettled: refresh });
  const purge = useMutation({ mutationFn: (id: string) => purgeSession(id), onSettled: refresh });
  return {
    /** Null until the list has loaded once. */
    items: deleted.data?.items ?? null,
    failed: deleted.isError,
    retry: () => void deleted.refetch(),
    /** The chat a restore or delete is running for. */
    busyId: restore.isPending ? restore.variables : purge.isPending ? purge.variables : null,
    restore: (id: string) => restore.mutateAsync(id),
    purge: (id: string) => purge.mutateAsync(id),
  };
}

/** The titles of the chats in Deleted, by id; read only while `enabled`. */
export function useDeletedChatNames(enabled: boolean): Map<string, string> {
  const { data } = useQuery({ queryKey: DELETED_KEY, queryFn: () => listDeletedSessions(), enabled, staleTime: 60 * 1000, retry: false });
  return new Map(data?.items.map(({ id, title }) => [id, title ?? UNTITLED]));
}
