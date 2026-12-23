'use client';

import { useEffect, useState } from 'react';

import { keepForViewer, readOfViewer } from './viewer-storage';

const STORAGE_KEY = 'madison.chat.folders';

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

/** Per browser and person: folders are how one viewer sorts the shared chats. */
function readStored(userId: string): Folders {
  try {
    const raw = readOfViewer(STORAGE_KEY, userId);
    const parsed = raw ? (JSON.parse(raw) as Partial<Folders>) : null;
    return { folders: Array.isArray(parsed?.folders) ? parsed.folders : [], placed: parsed?.placed ?? {} };
  } catch {
    return EMPTY;
  }
}

const newId = () => `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function useFolders(userId: string) {
  const [state, setState] = useState<Folders>(EMPTY);
  useEffect(() => setState(readStored(userId)), [userId]);

  const change = (edit: (before: Folders) => Folders) =>
    setState((before) => {
      const next = edit(before);
      keepForViewer(STORAGE_KEY, userId, next);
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
