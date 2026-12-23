'use client';

import { useEffect, useState } from 'react';

import { keepForViewer, readOfViewer } from './viewer-storage';

const STORAGE_KEY = 'madison.chat.pins';

/** Per browser and person: pins are how one viewer sorts the shared chats. Newest pin first. */
function readStored(userId: string): string[] {
  try {
    const parsed: unknown = JSON.parse(readOfViewer(STORAGE_KEY, userId) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function usePins(userId: string) {
  const [pinned, setPinned] = useState<string[]>([]);
  useEffect(() => setPinned(readStored(userId)), [userId]);
  const store = (value: string[]) => keepForViewer(STORAGE_KEY, userId, value);

  return {
    pinned,
    isPinned: (conversationId: string) => pinned.includes(conversationId),
    toggle: (conversationId: string) =>
      setPinned((before) => {
        const next = before.includes(conversationId) ? before.filter((id) => id !== conversationId) : [conversationId, ...before];
        store(next);
        return next;
      }),
    unpin: (conversationIds: string[]) =>
      setPinned((before) => {
        if (!conversationIds.some((id) => before.includes(id))) return before;
        const next = before.filter((id) => !conversationIds.includes(id));
        store(next);
        return next;
      }),
  };
}

export type PinsApi = ReturnType<typeof usePins>;
