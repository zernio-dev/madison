// For the server: node:crypto and node:zlib only, which a Worker has. The brain of one cloud workspace in R2 (docs/internals/brain-store.md).
//
// Keys, all under `ws/<workspace id>/`:
//   brain/<path>              the brain's files. The workspace's sandbox mounts this prefix read-only (mount.ts).
//   brain-history/<n>-<id>    one JSON entry per publish, newest first. Outside the mount: the sandbox cannot write history.
//   brain-undo/<id>/...       the files as they were before the last publish, to take it back (and to roll a failed one back).
//   brain-lock                one change at a time.
//   brain-import/<id>         an import in parts that is not finished.
//   brain-upload/<id>         the zip of an import that runs now.
// The workspace id comes from the server's session, never from the client, and is checked as text before it makes a key.
// Every file path is checked too (paths.ts): no key is ever made from a path that leaves `brain/`.

import { createHash } from 'node:crypto';

import {
  EXAMPLE_PRODUCT,
  EXAMPLE_READ_BYTES,
  type ExampleGone,
  PRODUCTS_INDEX,
  withoutExample,
} from '../../../../../apps/server/src/example-product.ts';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { isWorkspaceDeleted, WorkspaceDeletedError } from '@madison/core/db/workspace-deleted';
import type { BrainImportMode, BrainImportPreview, ImportResult, UndoResult } from '../brain-transfer-types';
import { MAX_FILE_BYTES, MAX_TREE_ENTRIES, type CompanyFile, type CompanyTree, type TreeNode } from '../company-files-types';
import { brainPathsOf, isEnvFile, isLeftOut } from './brain-paths';
import { type ImportCheck, type ImportFile, importId, MAX_CHANGE_FILES, MAX_IMPORT_FILES, PART_LIMITS, seenHash } from './import-parts';
import { inLanes } from './in-lanes';
import { BrainPathError, checkBrainPath, checkWorkspaceId, fileInTheWay, folderCheck, tooDeep } from './paths';
import {
  DEFAULT_STORAGE_CAPS,
  type BrainChange,
  type BrainEntry,
  type BrainHistoryEntry,
  type BrainStorage,
  type BrainStore,
  type ImportPart,
  type PublishResult,
  type StorageCaps,
  type StorageUse,
  type ZipUpload,
} from './types';
import { Crc32, fitsOneZip, ZipError, type ZipInput, type ZipLimits, zipStream } from './zip';
import { openZip, piecesOf, wholeOf, type ZipFile, type ZipSource } from './zip-read';
import type { WorkspaceBrainStore } from '../../workspace-exit/stores';

// ---- the part of an R2 binding that the store uses (a Worker passes its R2Bucket; the tests pass a fake)

export type R2ObjectLike = { key: string; size: number; etag: string; uploaded: Date; customMetadata?: Record<string, string> };
/** `body`: the bytes as they come; read or cancelled, never left. */
export type R2ObjectBodyLike = R2ObjectLike & { body: ReadableStream<Uint8Array>; arrayBuffer(): Promise<ArrayBuffer> };
/** `etagMatches`: write only over that version. `create`: write only where there is no object (`If-None-Match: *`). */
export type R2PutCondition = { etagMatches: string } | Headers;
export interface R2BucketLike {
  head(key: string): Promise<R2ObjectLike | null>;
  get(key: string, options?: { range: { offset: number; length: number } }): Promise<R2ObjectBodyLike | null>;
  /** Null when the condition does not hold: nothing was written. A stream must have a known length: an object's `body`, or `sized`. */
  put(
    key: string,
    value: Uint8Array | string | ReadableStream<Uint8Array>,
    options?: { onlyIf?: R2PutCondition; customMetadata?: Record<string, string> },
  ): Promise<R2ObjectLike | null>;
  delete(keys: string | string[]): Promise<void>;
  list(options: {
    prefix: string;
    cursor?: string;
    limit?: number;
    /** `customMetadata`: the list gives each object's metadata (the SHA-256 the store wrote). */
    include?: Array<'customMetadata'>;
  }): Promise<{ objects: R2ObjectLike[]; truncated: boolean; cursor?: string }>;
}

const create = (): Headers => new Headers({ 'if-none-match': '*' });

/** R2's code for a fault on its own side, with the words "Please try again". */
const PASSES = /\(10001\)/;
const READ_AGAIN_MS = [100, 400];
async function readAgain<T>(read: () => Promise<T>): Promise<T> {
  for (const wait of READ_AGAIN_MS) {
    try {
      return await read();
    } catch (error) {
      if (!(error instanceof Error && PASSES.test(error.message))) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return read();
}
/** The bucket, with each read made again after such a fault. A write is not: it may have been done. */
const readingAgain = (bucket: R2BucketLike): R2BucketLike => ({
  head: (key) => readAgain(() => bucket.head(key)),
  get: (key, options) => readAgain(() => bucket.get(key, options)),
  list: (options) => readAgain(() => bucket.list(options)),
  put: (key, value, options) => bucket.put(key, value, options),
  delete: (keys) => bucket.delete(keys),
});

// ---- errors, in the envelope of the app's routes

const invalid = (message: string, param?: string) => new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, status: 400, message, param });
const missing = (message: string) => new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message });
const conflict = (message: string) => new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message });
const tooBig = (message: string) => new ApiError({ code: ErrorCodes.PAYLOAD_TOO_LARGE, status: 413, message });

/** Each copy reads and writes at the same time, and a Worker has six connections open at a time. */
const COPIES_AT_ONCE = 3;
/** How long a lock holds when its holder stopped half way (a Worker that was ended): then the next change takes it over. Longer than a route may run (300 s). */
const LOCK_MS = 10 * 60 * 1000;
/** Until when an import in parts counts as running after its last part: as long as a route may run. */
const PART_MS = 5 * 60 * 1000;
/** The end of that time is for putting back what a change wrote: past it, nobody writes under a lock that another can take. */
const ROLL_BACK_MS = 2 * 60 * 1000;
/** The most files of one workspace's brain: each list of the brain reads them all. */
const MAX_BRAIN_FILES = MAX_IMPORT_FILES;
/** The files of the Storage view. */
const LARGEST_FILES = 100;
/** Madison reads it at the start of every chat. */
const MASTER = 'CLAUDE.md';
/** The limits of a zip that the cloud imports in one request. As many files as a brain may have. */
const R2_IMPORT_LIMITS: ZipLimits = { ...PART_LIMITS, files: MAX_BRAIN_FILES };
/** Export: a file up to this size is read whole; a bigger one goes from R2 to the zip as a stream. */
const WHOLE_FILE_MAX = 4 * 1024 * 1024;
/** Export: the files read before their turn, so that many small files do not wait for R2 one by one. */
const FILES_AHEAD = 6;
const BYTES_AHEAD = 8 * 1024 * 1024;
/** Import: a file up to this size is written from memory; a bigger one goes from the zip to its place in pieces. */
const WHOLE_IMPORT_MAX = 1024 * 1024;
/** The uploads of one workspace at the same time, and how long one can stay that a stopped Worker left. */
const MAX_UPLOAD_BYTES = 4 * PART_LIMITS.zipBytes;
const UPLOAD_MS = 15 * 60 * 1000;
/** Keys of the history sort newest first: R2 lists keys in order. */
const HISTORY_CLOCK = 9_999_999_999_999;

const hex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
const randomId = (): string => hex(crypto.getRandomValues(new Uint8Array(20)));
const sha256 = async (data: Uint8Array | string): Promise<string> =>
  hex(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', (typeof data === 'string' ? new TextEncoder().encode(data) : data) as Uint8Array<ArrayBuffer>),
    ),
  );
const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function decodeText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
}

/** The line of CLAUDE.md that names the workspace for the agent's database queries (as madison-agentd keeps it on an import). */
const CLAUDE_ID_LINE = /^(Workspace id in Madison's database: `)[^`\n]*(`[ \t\r]*)$/m;
const keepClaudeWorkspaceId = (text: string, id: string): string =>
  text.replace(CLAUDE_ID_LINE, (_line, start: string, end: string) => `${start}${id}${end}`);

/** Folders first, then files, each by name: the order of the Files view of a self-hosted Madison. */
const byFoldersThenName = (a: TreeNode, b: TreeNode) => {
  if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
  const [x, y] = [a.name.toLowerCase(), b.name.toLowerCase()];
  return x < y ? -1 : x > y ? 1 : byPath(a.name, b.name);
};

/** In `brain-undo/<id>/`: the copies are not removed by a later change. */
const KEEP = 'keep';

/** What a publish did to one file. */
type Done = {
  path: string;
  kind: 'added' | 'changed' | 'removed';
  /** The version that it wrote; null for a removed file, and while the answer to the write is not known. */
  etag: string | null;
  /** The version before; null for a new file. */
  base: string | null;
  /** Of the bytes that it wrote. */
  hash: string | null;
};

/** A change that failed, and could not put every file back. */
class HalfwayError extends ApiError {}

/** A file that a change writes. `open`: its bytes and their SHA-256 when its turn comes, so that a change of many big files fits a Worker. */
/** `from`: the hash of the file in the zip, when an import writes it with a line of this workspace. */
type Write = {
  path: string;
  size: number;
  open: () => Promise<{ hash: string; from?: string; data: Uint8Array | ReadableStream<Uint8Array> }>;
};

type Plan = {
  preview: BrainImportPreview;
  /** In the order of the zip's bytes. */
  take: Map<string, Omit<Write, 'path'> & { sha256: () => string }>;
  state: Map<string, BrainEntry>;
  /** What a Merge does beside the files of the zip, when its look said so (`preview.example`). */
  example: ExampleGone | null;
};

export type R2BrainStoreOptions = {
  bucket: R2BucketLike;
  /** From the session on the server. Checked here again. */
  workspaceId: string;
  caps?: StorageCaps;
  importLimits?: ZipLimits;
  now?: () => Date;
};

/** `pieces` as a stream that a bucket takes: it must know the length before the bytes. */
function sized(pieces: AsyncGenerator<Uint8Array>, size: number): ReadableStream<Uint8Array> {
  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await pieces.next();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      async cancel() {
        await pieces.return(undefined);
      },
    },
    { highWaterMark: 0 },
  );
  // Of Workers only.
  const { FixedLengthStream: Fixed } = globalThis as { FixedLengthStream?: new (size: number) => TransformStream<Uint8Array, Uint8Array> };
  return Fixed ? stream.pipeThrough(new Fixed(size)) : stream;
}

const isStream = (data: unknown): data is ReadableStream<Uint8Array> => data instanceof ReadableStream;

/** A zip in memory, as one that lies in the bucket. */
const inMemory = async (zip: Uint8Array): Promise<ZipSource> => ({
  size: zip.length,
  sha256: await sha256(zip),
  read: async (offset, length) => new Blob([zip.subarray(offset, offset + length) as Uint8Array<ArrayBuffer>]).stream(),
});

/** A brain of this size has no room. `before`: what it has now, for a brain over its room that gets no bigger. */
const noRoom = ({ after, before, max }: Record<'after' | 'before' | 'max', { bytes: number; files: number }>) =>
  (after.bytes > max.bytes && after.bytes > before.bytes) || (after.files > max.files && after.files > before.files);
const sizeOf = (files: Iterable<{ size: number }>) => {
  let bytes = 0;
  let count = 0;
  for (const file of files) {
    bytes += file.size;
    count += 1;
  }
  return { bytes, files: count };
};
const MAKE_ROOM =
  'Our team was told. Delete files on the Brain page, under Largest files, or ask the owner of the workspace to do it. Then try again';

type Start = (file: BrainEntry, stopped: () => boolean) => Promise<() => Promise<ZipInput>>;

/**
 * `files` one after the other, each started a little before its turn: at most FILES_AHEAD at once, and BYTES_AHEAD in memory.
 * `stopped`: the reader went away, or a file failed; a read that runs ahead then ends.
 */
async function* readAhead(files: BrainEntry[], start: Start): AsyncGenerator<ZipInput> {
  const waiting: Array<{ bytes: number; file: ReturnType<Start> }> = [];
  let next = 0;
  let bytes = 0;
  let over = false;
  try {
    while (next < files.length || waiting.length > 0) {
      while (next < files.length && waiting.length < FILES_AHEAD) {
        const file = files[next]!;
        // A big file is not kept in memory: it counts for nothing here.
        const size = file.size > WHOLE_FILE_MAX ? 0 : file.size;
        if (waiting.length > 0 && bytes + size > BYTES_AHEAD) break;
        const started = start(file, () => over);
        // Its error is thrown at its turn, below; one behind an earlier error is not an unhandled one.
        started.catch(() => {});
        waiting.push({ bytes: size, file: started });
        bytes += size;
        next += 1;
      }
      const first = waiting.shift()!;
      const open = await first.file;
      yield await open();
      bytes -= first.bytes;
    }
  } finally {
    over = true;
  }
}

export class R2BrainStore implements BrainStore {
  readonly kind = 'r2' as const;
  readonly maxZipBytes: number;
  readonly workspaceId: string;
  private bucket: R2BucketLike;
  private caps: StorageCaps;
  private importLimits: ZipLimits;
  private now: () => Date;
  private root: string;

  constructor({
    bucket,
    workspaceId,
    caps = DEFAULT_STORAGE_CAPS,
    importLimits = R2_IMPORT_LIMITS,
    now = () => new Date(),
  }: R2BrainStoreOptions) {
    this.workspaceId = checkWorkspaceId(workspaceId);
    this.bucket = readingAgain(bucket);
    this.caps = caps;
    this.importLimits = importLimits;
    this.maxZipBytes = importLimits.zipBytes;
    this.now = now;
    this.root = `ws/${this.workspaceId}/`;
  }

  /** The R2 key of a brain path. The only way a key of `brain/` is made. */
  keyOf(path: string): string {
    return `${this.root}brain/${checkBrainPath(path)}`;
  }

  private get brainPrefix() {
    return `${this.root}brain/`;
  }

  /** Every object under `prefix`, page after page. */
  private async listAll(prefix: string): Promise<R2ObjectLike[]> {
    const out: R2ObjectLike[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = await this.bucket.list({ prefix, cursor, limit: 1000, include: ['customMetadata'] });
      out.push(...page.objects.filter((object) => object.key.startsWith(prefix)));
      if (!page.truncated || !page.cursor) return out;
      cursor = page.cursor;
    }
  }

  /** The brain's files, by path. A key that is not a brain path (none should be: the mount is read-only) is left out. */
  async list(): Promise<Map<string, BrainEntry>> {
    const files = new Map<string, BrainEntry>();
    for (const object of await this.listAll(this.brainPrefix)) {
      const path = object.key.slice(this.brainPrefix.length);
      try {
        if (checkBrainPath(path) !== path) continue;
      } catch {
        continue;
      }
      const sha = object.customMetadata?.sha256;
      const from = object.customMetadata?.from;
      files.set(path, {
        path,
        size: object.size,
        modified: object.uploaded,
        etag: object.etag,
        sha256: sha && /^[0-9a-f]{64}$/.test(sha) ? sha : null,
        ...(from ? { from } : {}),
      });
    }
    return files;
  }

  /** The bytes of one file, or null. */
  async get(path: string): Promise<Uint8Array | null> {
    const object = await this.bucket.get(this.keyOf(path));
    return object ? new Uint8Array(await object.arrayBuffer()) : null;
  }

  /**
   * The bytes of one file if it holds at most `maxBytes`, `'too-big'` if it holds more, or null. One read: the object's size
   * is known before its bytes are read, so a bigger file never reaches memory, even one replaced since it was listed.
   */
  async getAtMost(path: string, maxBytes: number): Promise<Uint8Array | 'too-big' | null> {
    const object = await this.bucket.get(this.keyOf(path));
    if (!object) return null;
    if (object.size > maxBytes) {
      await (object as { body?: ReadableStream }).body?.cancel();
      return 'too-big';
    }
    return new Uint8Array(await object.arrayBuffer());
  }

  /** The first `bytes` bytes of one file, or all of a smaller one, or null. The rest is not read. */
  async getStart(path: string, bytes: number): Promise<Uint8Array | null> {
    const object = await this.bucket.get(this.keyOf(path));
    if (!object) return null;
    const start = new Uint8Array(Math.min(bytes, object.size));
    const reader = object.body.getReader();
    let at = 0;
    try {
      while (at < start.length) {
        const { done, value } = await reader.read();
        if (done) break;
        const part = value.subarray(0, start.length - at);
        start.set(part, at);
        at += part.length;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    return start.subarray(0, at);
  }

  /** What the brain may hold at most. */
  private async room(): Promise<{ bytes: number; files: number }> {
    return { bytes: await this.caps.maxBytes(this.workspaceId), files: MAX_BRAIN_FILES };
  }

  async storage(): Promise<BrainStorage> {
    const [list, [last], importing] = await Promise.all([
      this.list(),
      this.history(1),
      this.unfinishedImports(),
      this.dropOldUploads().catch(() => 0),
    ]);
    const largest = [...list.values()]
      .filter((file) => file.path !== MASTER)
      .sort((a, b) => b.size - a.size || byPath(a.path, b.path))
      .slice(0, LARGEST_FILES)
      .map(({ path, size, etag }) => ({ path, size, version: etag }));
    const undo = last?.source === 'delete' ? { id: last.id, files: last.removed.length } : null;
    return { largest, undo, importing };
  }

  // ---- the Files view

  async tree(): Promise<CompanyTree> {
    const files = [...(await this.list()).values()].sort((a, b) => byPath(a.path, b.path));
    const top: TreeNode[] = [];
    const folders = new Map<string, TreeNode[]>([['', top]]);
    let listed = 0;
    let truncated = false;
    const folderOf = (path: string): TreeNode[] | null => {
      const known = folders.get(path);
      if (known) return known;
      const slash = path.lastIndexOf('/');
      const parent = folderOf(slash === -1 ? '' : path.slice(0, slash));
      if (!parent || listed >= MAX_TREE_ENTRIES) return null;
      const children: TreeNode[] = [];
      parent.push({ name: path.slice(slash + 1), path, type: 'folder', children });
      listed += 1;
      folders.set(path, children);
      return children;
    };
    for (const file of files) {
      const slash = file.path.lastIndexOf('/');
      const into = folderOf(slash === -1 ? '' : file.path.slice(0, slash));
      if (!into || listed >= MAX_TREE_ENTRIES) {
        truncated = true;
        break;
      }
      into.push({ name: file.path.slice(slash + 1), path: file.path, type: 'file', size: file.size });
      listed += 1;
    }
    const order = (nodes: TreeNode[]) => {
      nodes.sort(byFoldersThenName);
      for (const node of nodes) if (node.type === 'folder') order(node.children);
    };
    order(top);
    // No folder on a computer to open: the page shows no path bar.
    return { children: top, truncated, hostPath: '', hostPathRelative: false };
  }

  async file(path: unknown): Promise<CompanyFile> {
    let clean: string;
    try {
      clean = checkBrainPath(path);
    } catch (error) {
      if (error instanceof BrainPathError) throw invalid(error.message, 'path');
      throw error;
    }
    const head = await this.bucket.head(this.keyOf(clean));
    if (!head) {
      // A folder is a prefix of other keys.
      const below = await this.bucket.list({ prefix: `${this.keyOf(clean)}/`, limit: 1 });
      if (below.objects.length > 0) throw invalid('path names a folder, not a file', 'path');
      throw missing('No such file');
    }
    if (head.size > MAX_FILE_BYTES) return { kind: 'too_big', path: clean, size: head.size };
    const bytes = await this.get(clean);
    if (!bytes) throw missing('No such file');
    if (bytes.length > MAX_FILE_BYTES) return { kind: 'too_big', path: clean, size: bytes.length };
    const text = decodeText(bytes);
    if (text === null) return { kind: 'binary', path: clean, size: bytes.length };
    return { kind: 'text', path: clean, size: bytes.length, markdown: /\.(md|markdown)$/i.test(clean), content: text };
  }

  // ---- one change at a time

  /** `until`: when another change can take the lock over. */
  private async withLock<T>(fn: (until: number) => Promise<T>): Promise<T> {
    const key = `${this.root}brain-lock`;
    const mine = this.now().getTime() + LOCK_MS;
    const value = JSON.stringify({ until: mine, id: randomId() });
    const running = (until: number) => {
      const minutes = Math.max(1, Math.ceil((until - this.now().getTime()) / 60_000));
      const time = minutes === 1 ? '1 minute' : `${minutes} minutes`;
      return conflict(`Another change of the brain is running. Try again when it is finished, within ${time}`);
    };
    let held = await this.bucket.put(key, value, { onlyIf: create() });
    if (!held) {
      const current = await this.bucket.get(key);
      let until = 0;
      try {
        if (current) until = Number((JSON.parse(new TextDecoder().decode(await current.arrayBuffer())) as { until?: unknown }).until);
      } catch {
        // A lock that cannot be read holds no time: it is taken over.
      }
      if (current && Number.isFinite(until) && until >= this.now().getTime()) throw running(until);
      held = await this.bucket.put(key, value, { onlyIf: current ? { etagMatches: current.etag } : create() });
      if (!held) throw running(mine);
    }
    try {
      return await fn(mine);
    } finally {
      // Only our own lock: one taken over after LOCK_MS is the other change's.
      // A lock that cannot be removed now ends by itself after LOCK_MS: the change is done, and is not an error for it.
      try {
        const now = await this.bucket.head(key);
        if (now?.etag === held.etag) await this.bucket.delete(key);
      } catch {}
      await this.clearDeleted();
    }
  }

  /**
   * After the last write of a change: a workspace that was deleted meanwhile keeps nothing of it. The delete marks the workspace
   * before it removes the files (workspace-exit/delete.ts), so one of the two always comes last and sees the other: a workspace
   * that is still open here is removed after these writes, and one that is marked is cleared here.
   */
  private async clearDeleted(): Promise<void> {
    // A look that fails says nothing about the change, which is written: it is taken as open.
    const deleted = await Promise.resolve(this.caps.deleted?.(this.workspaceId)).catch(isWorkspaceDeleted);
    if (!deleted) return;
    await workspaceBrainStoreOn(this.bucket).deleteAll(this.workspaceId);
    throw new WorkspaceDeletedError();
  }

  // ---- publish

  /**
   * Writes a change and one history entry, all or nothing: each file only over the version it started from (`change.base`),
   * so that two changes never lose each other's work. The storage caps are checked first. Returns the history entry's id
   * (null when the change changes nothing).
   */
  publish(change: BrainChange): Promise<PublishResult> {
    const writes = change.writes.map(({ path, data }) => ({
      path,
      size: data.length,
      open: async () => ({ hash: await sha256(data), data }),
    }));
    return this.withLock((until) => this.publishNow({ ...change, writes }, until));
  }

  /** Removes files for good once the next change of the brain is made; until then `undoDelete` takes it back. */
  async deleteFiles({ files, author }: { files: Array<{ path: string; version: string }>; author: string }): Promise<PublishResult> {
    if (files.some(({ path }) => path === MASTER)) throw invalid(`${MASTER} cannot be deleted: Madison reads it in every chat`);
    return this.publish({
      writes: [],
      deletes: files.map(({ path }) => path),
      base: Object.fromEntries(files.map(({ path, version }) => [path, version])),
      author,
      subject: `brain: ${files.length} ${files.length === 1 ? 'file' : 'files'} deleted`,
      source: 'delete',
    });
  }

  /** `change`, under the lock. An undo puts back what was there: it is not held to the storage caps. */
  /** `begin`: called when every check passed, before the first write. */
  private async publishNow(
    change: Omit<BrainChange, 'writes'> & { writes: Write[] },
    until: number,
    begin?: () => Promise<void>,
  ): Promise<PublishResult> {
    const writes = new Map<string, Write>();
    for (const write of change.writes) {
      const clean = this.checkedPath(write.path);
      if (writes.has(clean)) throw invalid(`${clean} is written twice`);
      writes.set(clean, write);
    }
    const stale = (path: string) =>
      conflict(
        change.source === 'delete'
          ? `${path} changed or went away after you looked. Nothing was deleted. Look at the list again`
          : `${path} changed since this change was made. Look at it again, then publish`,
      );
    const deletes = new Set<string>();
    for (const path of change.deletes) {
      const clean = this.checkedPath(path);
      if (writes.has(clean) || deletes.has(clean)) throw invalid(`${clean} is written and removed, or removed twice`);
      deletes.add(clean);
    }
    if (writes.size === 0 && deletes.size === 0) return { id: null, added: 0, changed: 0, removed: 0 };
    if (writes.size + deletes.size > MAX_CHANGE_FILES)
      throw tooBig(`This change has more than ${MAX_CHANGE_FILES} files. Make it in smaller parts`);

    // A delete alone makes room, so nothing holds it back.
    const capped = change.source !== 'undo' && writes.size > 0;
    const maxFile = capped ? await this.caps.maxFileBytes(this.workspaceId) : Infinity;
    for (const [path, { size }] of writes)
      if (size > maxFile) throw tooBig(`${path} is bigger than ${Math.round(maxFile / 1024 / 1024)} MB, the limit of one file`);

    const current = await this.list();
    for (const path of [...writes.keys(), ...deletes]) {
      if (!Object.hasOwn(change.base, path)) throw invalid(`the change has no base version for ${path}`);
      const base = change.base[path] ?? null;
      const now = current.get(path)?.etag ?? null;
      if (base !== now) throw stale(path);
    }
    for (const path of deletes) if (!current.has(path)) throw conflict(`${path} is not in the brain any more`);
    // An undo puts back what was there, however deep.
    const deep =
      change.source === 'undo'
        ? null
        : [...writes.keys()]
            .filter((path) => !current.has(path))
            .map(tooDeep)
            .find(Boolean);
    if (deep) throw invalid(deep);
    // A file must not be a folder of another file, before or after the change.
    const after = new Set([...current.keys()].filter((path) => !deletes.has(path)));
    for (const path of writes.keys()) after.add(path);
    const isFolder = folderCheck(after);
    for (const path of after) if (isFolder(path)) throw conflict(`${path} would be a file and a folder of the brain`);
    let grown: StorageUse | null = null;
    if (change.source !== 'undo') {
      const max = await this.room();
      const used = sizeOf([...after].map((path) => writes.get(path) ?? current.get(path)!));
      const full = noRoom({ after: used, before: sizeOf(current.values()), max });
      if (full) await this.caps.seen?.(this.workspaceId, { used, max, refused: true });
      else if (capped) grown = { used, max };
      if (full) throw tooBig(`The brain has no room for this change. ${MAKE_ROOM}`);
    }

    const id = randomId();
    const added = [...writes.keys()].filter((path) => !current.has(path)).sort(byPath);
    const changed = [...writes.keys()].filter((path) => current.has(path)).sort(byPath);
    const removed = [...deletes].sort(byPath);

    // The files as they were, kept until the next publish: the undo of this one, and the roll back if it fails half way.
    const undoRoot = `${this.root}brain-undo/${id}/`;
    const entry: BrainHistoryEntry = {
      id,
      at: this.now().toISOString(),
      author: change.author,
      subject: change.subject.replace(/[\r\n]+/g, ' ').slice(0, 300),
      source: change.source,
      sessionId: change.sessionId ?? null,
      added,
      changed,
      removed,
    };
    const before = Object.fromEntries([...changed, ...removed].map((path) => [path, current.get(path)!.etag]));
    const done: Done[] = [];
    // The manifest last: with it, the change is done, and the next one may remove its copies (dropOlderUndo).
    const log = async () => {
      const after = Object.fromEntries(done.map(({ path, etag }) => [path, etag]));
      await this.bucket.put(this.historyKey(entry), JSON.stringify(entry));
      await this.bucket.put(`${undoRoot}manifest.json`, JSON.stringify({ before, after }));
    };
    const inTime = () => {
      if (this.now().getTime() > until - ROLL_BACK_MS) throw conflict('This change took too long. Nothing was changed. Try again');
    };
    // An owner's delete is in the history before the first file goes: a Worker that is stopped halfway leaves an undo that puts
    // the removed ones back.
    const logFirst = change.source === 'delete';
    try {
      await inLanes([...changed, ...removed], COPIES_AT_ONCE, async (path) => {
        inTime();
        if (!(await this.copy(this.keyOf(path), `${undoRoot}files/${path}`))) throw stale(path);
      });
      await begin?.();
      if (logFirst) await log();
      for (const [path, write] of writes) {
        const base = current.get(path);
        inTime();
        const { data, hash, from } = await write.open();
        // Before the call: one that fails may have written the file. The roll back knows it by its hash.
        const step: Done = { path, kind: base ? 'changed' : 'added', etag: null, base: base?.etag ?? null, hash };
        done.push(step);
        const put = await this.putAll(this.keyOf(path), data, {
          onlyIf: base ? { etagMatches: base.etag } : create(),
          // So that an import compares a file by its hash, without reading it back.
          customMetadata: { sha256: hash, ...(from ? { from } : {}) },
        });
        if (!put) {
          done.pop();
          throw conflict(`${path} changed while this change was written. Nothing was changed`);
        }
        step.etag = put.etag;
      }
      for (const path of removed) {
        const now = await this.bucket.head(this.keyOf(path));
        inTime();
        if (now?.etag !== current.get(path)!.etag) throw conflict(`${path} changed while this change was written. Nothing was changed`);
        // Before the call: one that fails may have removed the file. The roll back writes only where there is none.
        done.push({ path, kind: 'removed', etag: null, base: current.get(path)!.etag, hash: null });
        await this.bucket.delete(this.keyOf(path));
      }
      if (!logFirst) await log();
    } catch (error) {
      if (await this.rollBack({ done, undoRoot, entry, until })) throw error;
      throw new HalfwayError({
        code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
        status: 503,
        message: logFirst
          ? 'The delete stopped halfway, and not every file is back. Press Undo on the Brain page, under Largest files'
          : 'The change stopped halfway, and not every file is as it was before. Try again in a moment',
      });
    }
    try {
      await this.dropOlderUndo(id);
      await this.dropOldUploads();
    } catch {
      // The change is done. The next one removes the older copies.
    }
    if (grown) await this.caps.seen?.(this.workspaceId, grown);
    return { id, added: added.length, changed: changed.length, removed: removed.length };
  }

  /** An object with its SHA-256 and the hash that it had in its zip, from the bucket to the bucket. A file without one (none should be) is read whole. */
  private async opened(key: string): Promise<{ hash: string; from?: string; data: Uint8Array | ReadableStream<Uint8Array> } | null> {
    const object = await this.bucket.get(key);
    if (!object) return null;
    const hash = object.customMetadata?.sha256;
    const from = object.customMetadata?.from;
    if (hash) return { hash, ...(from ? { from } : {}), data: object.body };
    const data = new Uint8Array(await object.arrayBuffer());
    return { hash: await sha256(data), data };
  }

  /** False when there is nothing at `from`, or `onlyIf` does not hold: nothing was written. */
  private async copy(from: string, to: string, onlyIf?: R2PutCondition): Promise<boolean> {
    const object = await this.opened(from);
    if (!object) return false;
    const customMetadata = { sha256: object.hash, ...(object.from ? { from: object.from } : {}) };
    return (await this.putAll(to, object.data, { ...(onlyIf ? { onlyIf } : {}), customMetadata })) !== null;
  }

  /** `put`, which never leaves a stream open: not when its condition does not hold, and not when it fails. */
  private async putAll(key: string, data: Uint8Array | ReadableStream<Uint8Array>, options: Parameters<R2BucketLike['put']>[2]) {
    let put: Awaited<ReturnType<R2BucketLike['put']>> = null;
    try {
      put = await this.bucket.put(key, data, options);
    } finally {
      if (!put && isStream(data)) await data.cancel().catch(() => {});
    }
    return put;
  }

  private historyKey({ at, id }: Pick<BrainHistoryEntry, 'at' | 'id'>): string {
    return `${this.root}brain-history/${String(HISTORY_CLOCK - Date.parse(at)).padStart(13, '0')}-${id}.json`;
  }

  private checkedPath(path: string): string {
    try {
      return checkBrainPath(path);
    } catch (error) {
      if (error instanceof BrainPathError) throw invalid(`${JSON.stringify(String(path).slice(0, 120))}: ${error.message}`, 'path');
      throw error;
    }
  }

  /**
   * Puts back what a failed publish wrote, over its own versions only. True when everything is as it was: only then the undo
   * copies go, and its history entry. Else they stay: they can be the only copy of a file.
   */
  private async rollBack({
    done,
    undoRoot,
    entry,
    until,
  }: {
    done: Done[];
    undoRoot: string;
    entry: BrainHistoryEntry;
    until: number;
  }): Promise<boolean> {
    let whole = true;
    for (const { path, kind, etag, base, hash } of done.reverse()) {
      try {
        // Another change can have the lock now: its files are not touched.
        if (this.now().getTime() > until) throw new Error('The time of the lock is over');
        const now = await this.bucket.head(this.keyOf(path));
        // The write, or the delete, of this file did not happen.
        if ((now?.etag ?? null) === base) continue;
        const ours = now && (now.etag === etag || (etag === null && now.customMetadata?.sha256 === hash));
        if (kind === 'added') {
          if (ours) await this.bucket.delete(this.keyOf(path));
          continue;
        }
        if ((now && !ours) || !(await this.copy(`${undoRoot}files/${path}`, this.keyOf(path), now ? { etagMatches: now.etag } : create())))
          whole = false;
      } catch {
        // The next file.
        whole = false;
      }
    }
    if (!whole) {
      try {
        await this.bucket.put(`${undoRoot}${KEEP}`, '');
        // The history has only changes that were made, and a delete, whose entry is its undo.
        if (entry.source !== 'delete') await this.bucket.delete(this.historyKey(entry));
      } catch {
        // Without the mark, the copies stay until the next change of the brain when the change was a delete, else for good.
      }
      return false;
    }
    try {
      await this.bucket.delete(this.historyKey(entry));
      const left = (await this.listAll(undoRoot)).map((object) => object.key);
      // R2 removes at most 1,000 keys in one call.
      for (let start = 0; start < left.length; start += 1000) await this.bucket.delete(left.slice(start, start + 1000));
    } catch {
      // The undo copies stay. The caller gets the error of the publish.
    }
    return true;
  }

  /** Only the last publish can be undone: the copies of the ones before it go. */
  private async dropOlderUndo(keep: string): Promise<void> {
    const prefix = `${this.root}brain-undo/`;
    const keys = (await this.listAll(prefix)).map((object) => object.key);
    // The copies of a change that failed, and could not put every file back, can be the only ones: they stay. So do the ones of a
    // change that never came to its end (no manifest).
    const has = new Set(keys);
    const old = keys.filter((key) => {
      const id = key.slice(prefix.length).split('/')[0]!;
      return id !== keep && has.has(`${prefix}${id}/manifest.json`) && !has.has(`${prefix}${id}/${KEEP}`);
    });
    for (let start = 0; start < old.length; start += 1000) await this.bucket.delete(old.slice(start, start + 1000));
  }

  /** The history, newest first. */
  async history(limit = 50): Promise<BrainHistoryEntry[]> {
    const prefix = `${this.root}brain-history/`;
    const page = await this.bucket.list({ prefix, limit: Math.min(Math.max(1, limit), 1000) });
    const entries: BrainHistoryEntry[] = [];
    for (const object of page.objects) {
      const body = await this.bucket.get(object.key);
      if (!body) continue;
      try {
        entries.push(JSON.parse(new TextDecoder().decode(await body.arrayBuffer())) as BrainHistoryEntry);
      } catch {
        // An entry that cannot be read is left out of the list.
      }
    }
    return entries;
  }

  // ---- export

  /** The files an export gives: all of the brain but env files, which can hold a secret. Refused before anything is read. */
  private async exportList(): Promise<BrainEntry[]> {
    const files = [...(await this.list()).values()].filter((file) => !isEnvFile(file.path)).sort((a, b) => byPath(a.path, b.path));
    // Far above the storage cap. Only a workspace whose cap staff raised past it gets here.
    if (!fitsOneZip(files)) throw conflict('the brain is more than 4 GB or 65,534 files, too big for one export');
    return files;
  }

  /** The files for a zip, in order, none read before its turn is near. Any size: a brain never fills a Worker's 128 MB. */
  async exportFiles(): Promise<AsyncGenerator<ZipInput>> {
    return readAhead(await this.exportList(), (file, stopped) => this.exportFile(file, stopped));
  }

  async exportZip(): Promise<{ name: string; body: ReadableStream<Uint8Array> }> {
    return { name: `${this.workspaceId}-brain.zip`, body: zipStream(await this.exportFiles()) };
  }

  /**
   * One file of an export. A small one is read whole. A big one is read twice, each time as a stream: for its CRC-32, which
   * a zip has before the bytes, then (`open`, when its turn comes) for the bytes, of the same version.
   */
  private async exportFile({ path, size, modified }: BrainEntry, stopped: () => boolean): Promise<() => Promise<ZipInput>> {
    const read = async () => {
      const object = await this.bucket.get(this.keyOf(path));
      if (!object) throw new Error(`${path} was removed from the brain during the export`);
      return object;
    };
    if (size <= WHOLE_FILE_MAX) {
      const object = await read();
      if (object.size <= WHOLE_FILE_MAX) {
        const data = new Uint8Array(await object.arrayBuffer());
        return async () => ({ path, modified, data });
      }
      await object.body.cancel();
    }
    const scan = async () => {
      const object = await read();
      const crc = new Crc32();
      const reader = object.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return { crc: crc.value, etag: object.etag };
        if (stopped()) {
          await reader.cancel();
          throw new Error('the export was stopped');
        }
        crc.add(value);
      }
    };
    let scanned = await scan();
    return async () => {
      for (let tries = 0; tries < 3; tries += 1) {
        const object = await read();
        if (object.etag === scanned.etag) return { path, modified, size: object.size, crc: scanned.crc, body: object.body };
        // Someone published this file since: its new version, from the start.
        await object.body.cancel();
        scanned = await scan();
      }
      throw new Error(`${path} kept changing during the export`);
    };
  }

  // ---- import

  /**
   * `use` with the zip of a request, which goes to the bucket as it comes in: a slow upload holds no memory. The zip is removed
   * after it, whatever happens; one that a stopped Worker left goes with a later import, change or look at the storage.
   */
  async withUpload<T>({ body, size }: { body: ReadableStream<Uint8Array>; size: number }, use: (zip: ZipUpload) => Promise<T>): Promise<T> {
    if (size > this.maxZipBytes) throw invalid(`The file is bigger than ${this.maxZipBytes / 1024 / 1024} MB`);
    const key = `${this.root}brain-upload/${randomId()}`;
    const sum = createHash('sha256');
    // R2 can give an error of its own for one of the upload: the person gets the reason.
    let broken: unknown;
    const counted = async function* () {
      let length = 0;
      for await (const piece of piecesOf(body)) {
        length += piece.length;
        if (length > size) throw (broken = invalid('The file is bigger than the upload says'));
        sum.update(piece);
        yield piece;
      }
      if (length !== size) throw (broken = invalid('The upload stopped before its end. Try again'));
    };
    try {
      try {
        await this.bucket.put(key, sized(counted(), size));
      } catch (error) {
        throw broken ?? error;
      }
      await this.clearDeleted();
      if ((await this.dropOldUploads(key)) > MAX_UPLOAD_BYTES)
        throw conflict('Other imports of this workspace are running. Try again when they are finished');
      const read: ZipSource['read'] = async (offset, length) => {
        const part = await this.bucket.get(key, { range: { offset, length } });
        if (!part) throw new Error('the upload of an import is gone');
        return part.body;
      };
      return await use({ size, sha256: sum.digest('hex'), read });
    } finally {
      await this.bucket.delete(key).catch(() => {});
    }
  }

  /** Removes the uploads that no import can still use, never `mine`. Returns the bytes of the others. */
  private async dropOldUploads(mine?: string): Promise<number> {
    const uploads = await this.listAll(`${this.root}brain-upload/`);
    const oldest = this.now().getTime() - UPLOAD_MS;
    const old = uploads.filter(({ key, uploaded }) => key !== mine && uploaded.getTime() < oldest);
    if (old.length > 0) await this.bucket.delete(old.slice(0, 1000).map(({ key }) => key));
    return sizeOf(uploads.filter((upload) => !old.includes(upload))).bytes;
  }

  async previewImport(zip: ZipUpload): Promise<BrainImportPreview> {
    return (await this.plan(zip)).preview;
  }

  /** `asIs`: a part of a bigger zip, whose paths are the brain's already. */
  private async plan(upload: ZipUpload, { asIs = false }: { asIs?: boolean } = {}): Promise<Plan> {
    const zip = upload instanceof Uint8Array ? await inMemory(upload) : upload;
    const refused = (error: unknown) => (error instanceof ZipError ? invalid(error.message) : error);
    let entries: ZipFile[];
    try {
      entries = await openZip(zip, this.importLimits);
    } catch (error) {
      throw refused(error);
    }
    const state = await this.list();
    const inBrain = asIs ? (path: string) => path : brainPathsOf(entries.map((entry) => entry.path));
    const take: Plan['take'] = new Map();
    const skipped: string[] = [];
    for (const entry of entries) {
      const path = inBrain(entry.path);
      if (isLeftOut(path)) {
        skipped.push(entry.path);
        continue;
      }
      try {
        checkBrainPath(path);
      } catch (error) {
        if (error instanceof BrainPathError) throw invalid(`${JSON.stringify(entry.path.slice(0, 120))}: ${error.message}`);
        throw error;
      }
      const small = async () => {
        const bytes = await wholeOf(entry.pieces(), entry.size);
        // One above WHOLE_IMPORT_MAX is taken as it is.
        const text = path === MASTER ? decodeText(bytes) : null;
        return text === null ? bytes : new TextEncoder().encode(keepClaudeWorkspaceId(text, this.workspaceId));
      };
      const whole = entry.size <= WHOLE_IMPORT_MAX;
      // Every file is unpacked and checked here once. What is kept is its size and its hash: its bytes are read again when they are written.
      let [size, hash] = [entry.size, ''];
      let from: string | undefined;
      try {
        if (whole) {
          const bytes = await small();
          [size, hash] = [bytes.length, await sha256(bytes)];
          if (path === MASTER) from = await sha256(await wholeOf(entry.pieces(), entry.size));
        } else {
          const sum = createHash('sha256');
          for await (const piece of entry.pieces()) sum.update(piece);
          hash = sum.digest('hex');
        }
      } catch (error) {
        throw refused(error);
      }
      take.set(path, {
        size,
        sha256: () => hash,
        open: async () => ({ hash, ...(from && from !== hash ? { from } : {}), data: whole ? await small() : sized(entry.pieces(), size) }),
      });
    }
    if (take.size === 0) throw invalid('the zip has no file of a brain');

    const { added, changed, unchanged, removed, folder, needsReplace, noRoomToMerge, noRoomAlone } = await this.compare(state, take);
    if (folder && !needsReplace) throw invalid(folder);
    if (noRoomAlone) throw tooBig('The brain has no room for this zip. Our team was told');
    const mergeConflict = folder
      ? `${folder}: only Replace can take this zip`
      : noRoomToMerge
        ? `The brain has no room to merge this zip. ${MAKE_ROOM}. Only Replace can take this zip now`
        : null;
    // One change takes at most MAX_CHANGE_FILES: the preview says so, not only the import.
    if (added.length + changed.length > MAX_CHANGE_FILES)
      throw tooBig(`This zip adds or changes more than ${MAX_CHANGE_FILES} files. Import it in smaller parts`);
    const stateText = [...state.values()]
      .map((file) => `${file.path}\0${file.etag}`)
      .sort(byPath)
      .join('\n');
    const token = await sha256(`${zip.sha256}:${await sha256(stateText)}`);
    // Never in a part of a bigger zip: it has no undo. And a change takes at most MAX_CHANGE_FILES.
    const mayGo = !asIs && !mergeConflict && added.length + changed.length + 2 <= MAX_CHANGE_FILES;
    const example = mayGo ? await this.exampleGone(state, take, [...added, ...changed]) : null;
    return {
      take,
      state,
      example,
      preview: {
        files: take.size,
        added,
        changed,
        unchanged,
        removed,
        skipped: skipped.sort(byPath),
        workspace: { id: this.workspaceId, zipId: null, name: null, zipName: null },
        mergeConflict,
        token,
        ...(example ? { example: { removed: example.removed, changed: example.changed, token: await sha256(`${token}:example`) } } : {}),
      },
    };
  }

  /** What a Merge that writes `written` does with the example product (example-product.ts). */
  private async exampleGone(state: Plan['state'], take: Plan['take'], written: string[]): Promise<ExampleGone | null> {
    const small = async (path: string) => {
      const entry = state.get(path);
      const bytes = entry && entry.size <= EXAMPLE_READ_BYTES ? await this.getAtMost(path, EXAMPLE_READ_BYTES) : null;
      return bytes === 'too-big' ? null : bytes;
    };
    const shipped = state.get(EXAMPLE_PRODUCT);
    if (!shipped) return null;
    const read = shipped.sha256 ? null : await small(EXAMPLE_PRODUCT);
    const inZip = take.get(PRODUCTS_INDEX);
    const data = inZip && inZip.size <= EXAMPLE_READ_BYTES ? (await inZip.open()).data : null;
    if (data && isStream(data)) await data.cancel();
    return withoutExample({
      written,
      inZip: (path) => take.has(path),
      sha256: shipped.sha256 ?? (read && (await sha256(read))),
      index: await small(PRODUCTS_INDEX),
      zipIndex: inZip && (data && !isStream(data) ? data : null),
    });
  }

  /** What a brain gets from `files`: new, changed and removed ones, and why it cannot take them. */
  private async compare(state: Map<string, BrainEntry>, files: Map<string, { size: number; sha256: () => string }>) {
    const removed = [...state.keys()].filter((path) => !files.has(path)).sort(byPath);
    const removable = new Set(removed);
    const isFolder = folderCheck(state.keys());
    let folder: string | null = null;
    // Replace takes away a file that is in the way of a folder. Nothing takes a file where the brain has a folder, as self-hosted.
    let needsReplace = true;
    for (const path of files.keys()) {
      // A file that the brain has already has no file above it.
      const inTheWay = state.has(path) ? null : fileInTheWay(path, (parent) => state.has(parent));
      if (isFolder(path)) [folder, needsReplace] = [`${path} is a folder here and a file in the zip`, false];
      else if (inTheWay) {
        folder ??= `${inTheWay} is a file here and a folder in the zip`;
        needsReplace &&= removable.has(inTheWay);
      }
      if (!needsReplace) break;
    }

    const added: string[] = [];
    const changed: string[] = [];
    let unchanged = 0;
    for (const [path, file] of files) {
      const here = state.get(path);
      if (!here) added.push(path);
      // An earlier import of the same file: only the line of the workspace is another one.
      else if (here.from === file.sha256()) unchanged += 1;
      else if (here.size !== file.size) changed.push(path);
      // By the hash the store wrote with the file; a file without one (none should be) is read.
      else if ((here.sha256 ?? (await sha256((await this.get(path)) ?? new Uint8Array()))) !== file.sha256()) changed.push(path);
      else unchanged += 1;
    }
    const [before, max] = [sizeOf(state.values()), await this.room()];
    const merged = sizeOf([...files.values(), ...removed.map((path) => state.get(path)!)]);
    const noRoomToMerge = noRoom({ after: merged, before, max });
    if (noRoomToMerge) await this.caps.seen?.(this.workspaceId, { used: merged, max, refused: true });
    return {
      added: added.sort(byPath),
      changed: changed.sort(byPath),
      unchanged,
      removed,
      folder,
      needsReplace,
      // Merge keeps every other file, Replace has only the zip's.
      noRoomToMerge,
      noRoomAlone: noRoom({ after: sizeOf(files.values()), before, max }),
    };
  }

  // ---- import of a big zip, in parts (import-parts.ts)

  async checkImport(files: ImportFile[]): Promise<ImportCheck> {
    const skipped: string[] = [];
    const take = new Map<string, { size: number; sha256: () => string }>();
    const maxFile = Math.min(await this.caps.maxFileBytes(this.workspaceId), this.importLimits.fileBytes);
    for (const { path, size, sha256: hash } of files) {
      if (isLeftOut(path)) {
        skipped.push(path);
        continue;
      }
      const clean = this.checkedPath(path);
      if (take.has(clean)) throw invalid(`the zip has ${clean} twice`);
      if (size > maxFile) throw tooBig(`${clean} is bigger than ${Math.round(maxFile / 1024 / 1024)} MB, the limit of one file`);
      take.set(clean, { size, sha256: () => hash });
    }
    if (take.size === 0) throw invalid('the zip has no file of a brain');
    const state = await this.list();
    const deep = [...take.keys()]
      .filter((path) => !state.has(path))
      .map(tooDeep)
      .find(Boolean);
    if (deep) throw invalid(deep);
    const { added, changed, unchanged, folder, noRoomToMerge } = await this.compare(state, take);
    if (folder) throw conflict(folder);
    if (noRoomToMerge) throw tooBig(`The brain has no room for this zip. ${MAKE_ROOM}`);
    return {
      added,
      changed,
      unchanged,
      skipped: skipped.sort(byPath),
      versions: Object.fromEntries(changed.map((path) => [path, state.get(path)!.etag])),
      started: (await this.bucket.head(this.importKey(await importId(files)))) !== null,
    };
  }

  /** One part, as a Merge with every check of an import. The brain is marked as not finished until the last one is in. */
  async importPart({ zip, seen, id, done, total, author }: ImportPart): Promise<ImportResult> {
    const mark = this.importKey(id);
    const { preview, take, state } = await this.plan(zip, { asIs: true });
    if (preview.mergeConflict) throw conflict(preview.mergeConflict);
    const versions = Object.fromEntries([...take.keys()].flatMap((path) => (state.has(path) ? [[path, state.get(path)!.etag]] : [])));
    if ((await seenHash([...take.keys()], versions)) !== seen)
      throw conflict('A file of this zip changed in the brain after you looked. Look at the list again');
    // Before the first write: a Worker that is stopped halfway leaves the mark.
    /** What a part that wrote nothing does with the mark: as it was. */
    let undoMark = async () => {};
    const markOf = (files: number) => JSON.stringify({ done: files, total, at: this.now().getTime() });
    const begin = async () => {
      const went = Math.max(0, done - take.size);
      const before = await this.bucket.get(mark);
      if (before) {
        // An import that goes on after a stop runs again from now. A mark that went away meanwhile stays away.
        const old = await before.arrayBuffer();
        const now = await this.bucket.put(mark, markOf(went), { onlyIf: { etagMatches: before.etag } });
        if (now) undoMark = async () => void (await this.bucket.put(mark, new Uint8Array(old), { onlyIf: { etagMatches: now.etag } }));
        return;
      }
      undoMark = () => this.endImport(id);
      await this.bucket.put(mark, markOf(went));
    };
    let result: PublishResult;
    try {
      const change = this.mergeOf({ preview, take, state, author, subject: 'brain: import of a zip, in parts' });
      result = await this.withLock((until) => this.publishNow(change, until, begin));
    } catch (error) {
      // Nothing of this import is in the brain.
      if (!(error instanceof HalfwayError)) await undoMark().catch(() => undefined);
      throw error;
    }
    if (done >= total) await this.endImport(id);
    else await this.bucket.put(mark, markOf(done));
    await this.clearDeleted();
    return { commit: result.id, added: result.added, changed: result.changed, removed: 0, settingsChanged: false };
  }

  private importKey(id: string): string {
    if (!/^[0-9a-f]{64}$/.test(id)) throw invalid('the import has no valid id', 'id');
    return `${this.root}brain-import/${id}`;
  }

  async endImport(id: string): Promise<void> {
    await this.bucket.delete(this.importKey(id));
  }

  private async unfinishedImports(): Promise<BrainStorage['importing']> {
    const prefix = `${this.root}brain-import/`;
    const { objects } = await this.bucket.list({ prefix, limit: 10 });
    const imports = await Promise.all(
      objects.map(async ({ key }) => {
        const mark = await this.bucket.get(key);
        if (!mark) return [];
        try {
          const { done, total, at } = JSON.parse(new TextDecoder().decode(await mark.arrayBuffer())) as Record<string, unknown>;
          const running = Number(at) + PART_MS > this.now().getTime();
          return [{ id: key.slice(prefix.length), done: Number(done), total: Number(total), running }];
        } catch {
          return [];
        }
      }),
    );
    return imports.flat();
  }

  private mergeOf({ preview, take, state, author, subject }: Omit<Plan, 'example'> & { author?: string | null; subject: string }): Omit<
    BrainChange,
    'writes'
  > & {
    writes: Write[];
  } {
    const wanted = new Set([...preview.added, ...preview.changed]);
    const writes = [...take].flatMap(([path, { size, open }]) => (wanted.has(path) ? [{ path, size, open }] : []));
    return {
      writes,
      deletes: [],
      base: Object.fromEntries(writes.map(({ path }) => [path, state.get(path)?.etag ?? null])),
      author: author || 'import',
      subject,
      source: 'import',
    };
  }

  async importZip({
    zip,
    mode,
    token,
    author,
  }: {
    zip: ZipUpload;
    mode: BrainImportMode;
    token: string;
    author?: string | null;
  }): Promise<ImportResult> {
    const plan = await this.plan(zip);
    const { preview, state } = plan;
    // Only a Merge whose look said it takes the example away.
    const gone = mode === 'merge' && preview.example?.token === token ? plan.example : null;
    if (!gone && preview.token !== token) throw conflict('the zip or the brain changed since you looked. Choose the zip again');
    if (mode === 'merge' && preview.mergeConflict) throw conflict(preview.mergeConflict);
    const change = this.mergeOf({ ...plan, author, subject: `brain: import of a zip (${mode})` });
    if (mode === 'replace') {
      change.deletes = preview.removed;
      for (const path of preview.removed) change.base[path] = state.get(path)!.etag;
    }
    if (gone) {
      change.deletes = gone.removed;
      const { index } = gone;
      if (index)
        for (const path of gone.changed)
          change.writes.push({ path, size: index.length, open: async () => ({ hash: await sha256(index), data: index }) });
      for (const path of [...gone.removed, ...gone.changed]) change.base[path] = state.get(path)!.etag;
    }
    const result = await this.withLock((until) => this.publishNow(change, until));
    return { commit: result.id, added: result.added, changed: result.changed, removed: result.removed, settingsChanged: false };
  }

  async undoImport(commit: string, author?: string | null): Promise<UndoResult> {
    if (!/^[0-9a-f]{40}$/.test(commit)) throw invalid('commit must be the one of the import', 'commit');
    const result = await this.undoLast({ id: commit, source: 'import', author: author || 'import' });
    return { commit: result.id ?? commit, settingsChanged: false };
  }

  undoDelete(id: string, author: string): Promise<PublishResult> {
    return this.undoLast({ id, source: 'delete', author });
  }

  /** Takes back the change `id` while it is the last one of the brain, and no file it wrote changed since. */
  private undoLast({ id, source, author }: { id: string; source: 'import' | 'delete'; author: string }): Promise<PublishResult> {
    return this.withLock(async (until) => {
      const [last] = await this.history(1);
      if (!last || last.id !== id || last.source !== source)
        throw conflict(`Only the last change of the brain can be undone, and this ${source} is not it any more`);
      const gone = () => conflict(`This ${source} can no longer be undone`);
      const undoRoot = `${this.root}brain-undo/${id}/`;
      const manifest = await this.bucket.get(`${undoRoot}manifest.json`);
      if (!manifest) throw gone();
      type Versions = Record<string, string | null>;
      const { after, before = {} } = JSON.parse(new TextDecoder().decode(await manifest.arrayBuffer())) as {
        after: Versions;
        before?: Versions;
      };
      // A delete that was stopped halfway: the files that it did not reach are still there, as they were.
      const here = await this.list();
      const untouched = (path: string) => source === 'delete' && here.has(path) && here.get(path)!.etag === before[path];
      const copies = new Map((await this.listAll(`${undoRoot}files/`)).map((object) => [object.key, object.size]));
      const back = [...last.changed, ...last.removed].filter((path) => !untouched(path));
      const writes = back.map((path): Write => {
        const key = `${undoRoot}files/${this.checkedPath(path)}`;
        const size = copies.get(key);
        if (size === undefined) throw gone();
        const open = async () => {
          const before = await this.opened(key);
          if (!before) throw gone();
          return before;
        };
        return { path, size, open };
      });
      const base: Record<string, string | null> = {};
      for (const path of [...last.added, ...back]) base[path] = after[path] ?? null;
      if (back.length === 0 && last.added.length === 0) {
        await this.bucket.delete(this.historyKey(last));
        return { id: null, added: 0, changed: 0, removed: 0 };
      }
      const result = await this.publishNow(
        {
          writes,
          deletes: last.added,
          base,
          author,
          subject: source === 'import' ? 'brain: undo of an import' : 'brain: undo of a delete',
          source: 'undo',
        },
        until,
      );
      try {
        // Every file is back: these copies can go with the next change.
        await this.bucket.delete(`${undoRoot}${KEEP}`);
      } catch {
        // They stay.
      }
      return result;
    });
  }
}

/**
 * The brain part of a workspace's export and delete (workspace-exit/stores.ts), on the same bucket: the cloud Worker registers
 * it with registerWorkspaceStores. The delete removes every object under `ws/<id>/` (the brain, its history and undo copies,
 * the lock, the agent's saved sessions), and can run again after a failure.
 */
export function workspaceBrainStoreOn(bucket: R2BucketLike): WorkspaceBrainStore {
  return {
    async exportFiles(workspaceId) {
      const store = new R2BrainStore({ bucket, workspaceId });
      if ((await store.list()).size === 0) return null;
      return { files: await store.exportFiles() };
    },
    async hasFiles(workspaceId) {
      return (await bucket.list({ prefix: `ws/${checkWorkspaceId(workspaceId)}/`, limit: 1 })).objects.length > 0;
    },
    async deleteAll(workspaceId) {
      const prefix = `ws/${checkWorkspaceId(workspaceId)}/`;
      let last: string | null = null;
      for (;;) {
        // Always the first page: what was deleted is gone from the next list.
        const page = await bucket.list({ prefix, limit: 1000 });
        const keys = page.objects.map((object) => object.key).filter((key) => key.startsWith(prefix));
        if (keys.length === 0) return;
        // A delete that took nothing away would loop for ever: stop, and the next run starts again.
        if (keys[0] === last) throw new Error(`the objects of workspace ${workspaceId} did not go: the delete stopped`);
        last = keys[0]!;
        await bucket.delete(keys);
      }
    },
  };
}
