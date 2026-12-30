// Client-safe and Workers-safe: no node imports. The brain store: where the company brain's files are, for the Brain page,
// its Export and Import, and the publish of what a chat learned (docs/internals/brain-store.md).
//
// Two stores:
// - the folder store (folder.ts): a self-hosted Madison's company folder, a git repository that madison-agentd writes. The
//   Files view reads it, export and import go through madison-agentd, and a chat's learnings are published by
//   madison-agentd's git staging. Nothing of that changes with this interface.
// - the R2 store (r2.ts): a Madison in the cloud. The files are R2 objects under `ws/<workspace id>/brain/`, which the
//   workspace's sandbox mounts read-only. A publish writes the files and one history entry, outside the mount.

import type { BrainImportMode, BrainImportPreview, ImportResult, UndoResult } from '../brain-transfer-types';
import type { CompanyFile, CompanyTree } from '../company-files-types';
import type { ImportCheck, ImportFile } from './import-parts';
import type { ZipSource } from './zip-read';

/** The zip of an import: its bytes, or where they lie (`withUpload`). */
export type ZipUpload = Uint8Array | ZipSource;

/** One part of a zip that goes in parts, and how much of the zip the brain has after it. */
export type ImportPart = { zip: ZipUpload; seen: string; id: string; done: number; total: number; author?: string | null };

/** What the Brain page and its routes need from any store. */
export interface BrainStore {
  readonly kind: 'folder' | 'r2';
  /** The biggest zip an import takes: the route reads no more of the upload. */
  readonly maxZipBytes: number;
  /** The tree of the brain's files, for the Files view. */
  tree(): Promise<CompanyTree>;
  /** One file, by its path in the tree. A path is checked here, never trusted. */
  file(path: unknown): Promise<CompanyFile>;
  /** The brain as one zip, with its file name. */
  exportZip(): Promise<{ name: string; body: ReadableStream<Uint8Array> | null }>;
  /** `use` with the zip of a request, kept outside of the memory while it runs (the R2 store only). `size`: of the whole body. */
  withUpload?<T>(upload: { body: ReadableStream<Uint8Array>; size: number }, use: (zip: ZipUpload) => Promise<T>): Promise<T>;
  /** What an import of `zip` would do. Nothing changes. */
  previewImport(zip: ZipUpload): Promise<BrainImportPreview>;
  /** The import, as the preview with `token` showed it. */
  importZip(input: { zip: ZipUpload; mode: BrainImportMode; token: string; author?: string | null }): Promise<ImportResult>;
  /** Takes back the import `commit` while it is still the last change. `author`: who, for the history (the cloud's). */
  undoImport(commit: string, author?: string | null): Promise<UndoResult>;
  /** What an import of these files would do, before the first part of a big zip is sent (the R2 store only). Nothing changes. */
  checkImport?(files: ImportFile[]): Promise<ImportCheck>;
  /**
   * One part of a big zip, over the versions that the person saw (`seen`: seenHash of import-parts.ts). `id`: importId of the zip,
   * `done` and `total`: how many of its files the brain has after this part, for the notice only.
   */
  importPart?(input: ImportPart): Promise<ImportResult>;
  /** An import in parts is over: finished, or left as it is. */
  endImport?(id: string): Promise<void>;
  /** What the brain takes of its limits, and its largest files (the R2 store only: a folder has no limit). */
  storage?(): Promise<BrainStorage>;
  /** Removes files, each only while it is the version named: all of them or none. The last change can be taken back. */
  deleteFiles?(input: { files: Array<{ path: string; version: string }>; author: string }): Promise<PublishResult>;
  /** Takes back the delete `id` while it is still the last change. */
  undoDelete?(id: string, author: string): Promise<PublishResult>;
  /** One change over the versions it names (the R2 store only): a chat's staged files, approved by a person. */
  publish?(change: BrainChange): Promise<PublishResult>;
  /** The files with their versions, and the bytes of one up to a size (the R2 store only). */
  list?(): Promise<Map<string, BrainEntry>>;
  getAtMost?(path: string, maxBytes: number): Promise<Uint8Array | 'too-big' | null>;
  /** The first `bytes` bytes of one file, or all of a smaller one (the R2 store only). */
  getStart?(path: string, bytes: number): Promise<Uint8Array | null>;
}

/** What the Largest files view of the Brain page shows. `version`: pass it back to delete the file. */
export type BrainStorage = {
  /** The largest files, the largest first. */
  largest: Array<{ path: string; size: number; version: string }>;
  /** The last change of the brain when it is a delete: it can be taken back. */
  undo: { id: string; files: number } | null;
  /** The imports in parts that are not finished: the brain has `done` of the `total` files of such a zip. `running`: a part came a short time ago. */
  importing: Array<{ id: string; done: number; total: number; running: boolean }>;
};

/**
 * One file of the brain as the R2 store lists it. `etag`: the version of the object, for a write that must not lose another. `from`: the hash
 * that it had in the zip, when the import changed its line of the workspace.
 */
export type BrainEntry = { path: string; size: number; modified: Date; etag: string; sha256: string | null; from?: string };

/**
 * One publish: the files to write and the ones to remove. `base` gives, for each path, the version that the change started
 * from (`null`: the file was not there). A file whose version is not that any more is a conflict, and nothing is written.
 */
export type BrainChange = {
  writes: Array<{ path: string; data: Uint8Array }>;
  deletes: string[];
  base: Record<string, string | null>;
  /** Who publishes: a person's email, or `madison` for a job. */
  author: string;
  /** One line for the history, as a learn commit's subject. */
  subject: string;
  /** What made the change. */
  source: 'chat' | 'job' | 'import' | 'undo' | 'delete';
  /** The chat session, for a change from a chat. */
  sessionId?: string;
};

/** A history entry of the R2 store: what a commit of the company folder is in self-hosted. `id`: 40 hex characters. */
export type BrainHistoryEntry = {
  id: string;
  at: string;
  author: string;
  subject: string;
  source: BrainChange['source'];
  sessionId: string | null;
  added: string[];
  changed: string[];
  removed: string[];
};

export type PublishResult = { id: string | null; added: number; changed: number; removed: number };

/**
 * The storage caps of one workspace. The limits (packages/core/limits/) own them: the R2 store reads
 * them through this interface, with the public defaults.
 */
export interface StorageCaps {
  /** The most bytes of the brain's files (images included) of one workspace. */
  maxBytes(workspaceId: string): Promise<number> | number;
  /** The most bytes of one file. */
  maxFileBytes(workspaceId: string): Promise<number> | number;
  /** Whether the workspace is being deleted, or is deleted. Absent: never (a store with no such workspaces). */
  deleted?(workspaceId: string): Promise<boolean>;
  /** Hears what the brain holds after a change, and what a change that found no room would have made of it. It does not throw. */
  seen?(workspaceId: string, use: StorageUse): Promise<void>;
}
type Size = { bytes: number; files: number };
/** `refused`: the change found no room, so `used` is what the brain would hold, not what it holds. */
export type StorageUse = { used: Size; max: Size; refused?: true };

export const DEFAULT_STORAGE_CAPS: StorageCaps = {
  maxBytes: () => 500 * 1024 * 1024,
  maxFileBytes: () => 25 * 1024 * 1024,
};
