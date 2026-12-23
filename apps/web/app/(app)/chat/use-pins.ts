'use client';

import { useEffect, useState } from 'react';

const STORAGE_KEY = 'madison.chat.pins';

/** Per browser: pins are how one viewer sorts the shared chats. Newest pin first. */
function readStored(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function store(value: string[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // A browser that refuses storage still keeps the pins for this visit.
  }
}

export function usePins() {
  const [pinned, setPinned] = useState<string[]>([]);
  useEffect(() => setPinned(readStored()), []);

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
