'use client';

import { useEffect, useRef, useState } from 'react';
import type { SeenSeqs } from './conversation-attention';
import { keepForViewer, readOfViewer } from './viewer-storage';

const STORAGE_KEY = 'madison.chat.seen';
const MARKED_KEY = 'madison.chat.unread';

/** Per browser and person: the browser is the only place that knows what this viewer has looked at. */
function readStored(userId: string): SeenSeqs | null {
  try {
    const raw = readOfViewer(STORAGE_KEY, userId);
    return raw ? (JSON.parse(raw) as SeenSeqs) : null;
  } catch {
    return null;
  }
}

function readMarked(userId: string): string[] {
  try {
    const parsed: unknown = JSON.parse(readOfViewer(MARKED_KEY, userId) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Which seq of each conversation this person has seen in this browser. The open conversation counts as seen up to its live seq;
 * the first list they ever see here counts as seen whole, so dots mark only what happens from then on.
 */
export function useSeen({
  userId,
  listed,
  openId,
  openSeq,
}: {
  userId: string;
  listed: Array<{ id: string; lastSeq: number }> | null;
  openId: string | null;
  openSeq: number;
}) {
  const [seen, setSeen] = useState<SeenSeqs | null>(null);
  /** Chats the viewer marked unread: they keep the dot until they are next opened. */
  const [marked, setMarked] = useState<string[]>([]);
  useEffect(() => setMarked(readMarked(userId)), [userId]);
  const changeMarked = (edit: (before: string[]) => string[]) =>
    setMarked((before) => {
      const next = edit(before);
      if (next === before) return before;
      keepForViewer(MARKED_KEY, userId, next);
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
    const stored = readStored(userId);
    const initial = stored ?? Object.fromEntries(listed.map((one) => [one.id, one.lastSeq]));
    if (!stored) keepForViewer(STORAGE_KEY, userId, initial);
    setSeen(initial);
  }, [seen, listed, userId]);

  useEffect(() => {
    if (seen === null || openId === null) return;
    const listedSeq = listed?.find((one) => one.id === openId)?.lastSeq ?? 0;
    const upTo = Math.max(openSeq, listedSeq);
    if ((seen[openId] ?? 0) >= upTo) return;
    const next = { ...seen, [openId]: upTo };
    keepForViewer(STORAGE_KEY, userId, next);
    setSeen(next);
  }, [seen, listed, openId, openSeq, userId]);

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
        keepForViewer(STORAGE_KEY, userId, next);
        return next;
      });
    },
  };
}
