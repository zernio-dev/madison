'use client';

import { useEffect, useRef, useState } from 'react';
import type { SeenSeqs } from './conversation-attention';

const STORAGE_KEY = 'madison.chat.seen';
const MARKED_KEY = 'madison.chat.unread';

/** Per browser, not per staff member: the browser is the only place that knows what this viewer has looked at. */
function readStored(): SeenSeqs | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as SeenSeqs) : null;
  } catch {
    return null;
  }
}

function store(seen: SeenSeqs): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(seen));
  } catch {
    // A browser that refuses storage still shows the right marks for this visit.
  }
}

function readMarked(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(MARKED_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function storeMarked(marked: string[]): void {
  try {
    window.localStorage.setItem(MARKED_KEY, JSON.stringify(marked));
  } catch {
    // Kept for this visit.
  }
}

/**
 * Which seq of each conversation this browser has seen. The open conversation counts as seen up to its live seq;
 * the first list this browser ever sees counts as seen whole, so dots mark only what happens from then on.
 */
export function useSeen({
  listed,
  openId,
  openSeq,
}: {
  listed: Array<{ id: string; lastSeq: number }> | null;
  openId: string | null;
  openSeq: number;
}) {
  const [seen, setSeen] = useState<SeenSeqs | null>(null);
  /** Chats the viewer marked unread: they keep the dot until they are next opened. */
  const [marked, setMarked] = useState<string[]>([]);
  useEffect(() => setMarked(readMarked()), []);
  const changeMarked = (edit: (before: string[]) => string[]) =>
    setMarked((before) => {
      const next = edit(before);
      if (next === before) return before;
      storeMarked(next);
      return next;
    });
  /** Opening a chat reads it; marking the chat that is already open waits until it is opened again. */
  const lastOpened = useRef<string | null>(null);
  useEffect(() => {
    if (openId === lastOpened.current) return;
    lastOpened.current = openId;
    if (openId) changeMarked((before) => (before.includes(openId) ? before.filter((id) => id !== openId) : before));
  });

  useEffect(() => {
    if (seen !== null || listed === null) return;
    const stored = readStored();
    const initial = stored ?? Object.fromEntries(listed.map((one) => [one.id, one.lastSeq]));
    if (!stored) store(initial);
    setSeen(initial);
  }, [seen, listed]);

  useEffect(() => {
    if (seen === null || openId === null) return;
    const listedSeq = listed?.find((one) => one.id === openId)?.lastSeq ?? 0;
    const upTo = Math.max(openSeq, listedSeq);
    if ((seen[openId] ?? 0) >= upTo) return;
    const next = { ...seen, [openId]: upTo };
    store(next);
    setSeen(next);
  }, [seen, listed, openId, openSeq]);

  return {
    seen: seen ?? {},
    isMarked: (id: string) => marked.includes(id),
    markUnread: (id: string) => changeMarked((before) => (before.includes(id) ? before : [...before, id])),
    /** Clears the mark and counts everything listed so far as seen. */
    markRead: (id: string) => {
      changeMarked((before) => (before.includes(id) ? before.filter((one) => one !== id) : before));
      const lastSeq = listed?.find((one) => one.id === id)?.lastSeq ?? 0;
      setSeen((before) => {
        if (!before || (before[id] ?? 0) >= lastSeq) return before;
        const next = { ...before, [id]: lastSeq };
        store(next);
        return next;
      });
    },
  };
}
