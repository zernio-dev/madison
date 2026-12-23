'use client';

import { useEffect, useState } from 'react';

const STORAGE_KEY = 'madison.chat.folders';
const keyOf = (userId: string) => `${STORAGE_KEY}.${userId}`;

export interface ChatFolder {
  id: string;
  name: string;
  open: boolean;
}

interface Folders {
  folders: ChatFolder[];
  placed: Record<string, string>;
}

const EMPTY: Folders = { folders: [], placed: {} };

/**
 * Per browser and person: folders are how one viewer sorts the shared chats, and the next person who logs in here does not see their names.
 * A list kept with no person becomes the list of the first person who opens the chat and has none.
 */
function readStored(userId: string): Folders {
  try {
    let raw = window.localStorage.getItem(keyOf(userId));
    const older = raw === null ? window.localStorage.getItem(STORAGE_KEY) : null;
    if (older !== null) {
      window.localStorage.setItem(keyOf(userId), older);
      window.localStorage.removeItem(STORAGE_KEY);
      raw = older;
    }
    const parsed = raw ? (JSON.parse(raw) as Partial<Folders>) : null;
    return { folders: Array.isArray(parsed?.folders) ? parsed.folders : [], placed: parsed?.placed ?? {} };
  } catch {
    return EMPTY;
  }
}

function store(userId: string, value: Folders): void {
  try {
    window.localStorage.setItem(keyOf(userId), JSON.stringify(value));
  } catch {
    // A browser that refuses storage still keeps the folders for this visit.
  }
}

const newId = () => `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function useFolders(userId: string) {
  const [state, setState] = useState<Folders>(EMPTY);
  useEffect(() => setState(readStored(userId)), [userId]);

  const change = (edit: (before: Folders) => Folders) =>
    setState((before) => {
      const next = edit(before);
      store(userId, next);
      return next;
    });
  const editFolder = (id: string, patch: Partial<ChatFolder>) =>
    change((before) => ({ ...before, folders: before.folders.map((one) => (one.id === id ? { ...one, ...patch } : one)) }));

  return {
    folders: state.folders,
    folderOf: (conversationId: string): string | null => {
      const folderId = state.placed[conversationId];
      return folderId && state.folders.some((one) => one.id === folderId) ? folderId : null;
    },
    create: (name: string): string => {
      const id = newId();
      change((before) => ({ ...before, folders: [{ id, name, open: true }, ...before.folders] }));
      return id;
    },
    rename: (id: string, name: string) => {
      const trimmed = name.trim();
      if (trimmed) editFolder(id, { name: trimmed });
    },
    expand: (id: string) => editFolder(id, { open: true }),
    toggle: (id: string) =>
      change((before) => ({
        ...before,
        folders: before.folders.map((one) => (one.id === id ? { ...one, open: !one.open } : one)),
      })),
    /** Its conversations go back to the main list; none is deleted. */
    remove: (id: string) =>
      change((before) => ({
        folders: before.folders.filter((one) => one.id !== id),
        placed: Object.fromEntries(Object.entries(before.placed).filter(([, folderId]) => folderId !== id)),
      })),
    move: (conversationIds: string[], folderId: string | null) =>
      change((before) => {
        const placed = { ...before.placed };
        for (const conversationId of conversationIds) {
          if (folderId) placed[conversationId] = folderId;
          else delete placed[conversationId];
        }
        return { ...before, placed };
      }),
  };
}

export type FoldersApi = ReturnType<typeof useFolders>;
