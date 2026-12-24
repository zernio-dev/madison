// Workers-safe: no node imports. What a cloud chat staged in its working copy of the brain, kept in R2 until a person
// approves or rejects it, as madison-agentd keeps it in the chat's worktree:
//   ws/<id>/chat-staged/<chat>/manifest.json   each staged path: added, modified or deleted, its base version (R2 etag),
//                                              and the SHA-256 of the staged bytes
//   ws/<id>/chat-staged/<chat>/files/<path>    the bytes of each added or modified file
// Outside `ws/<id>/brain/`: the sandbox's read-only mount never shows it, and only the Workspace Durable Object (which
// writes it after a turn) and the app (which publishes it through the brain store) read it.

import { inLanes } from './in-lanes';
import { checkBrainPath, checkWorkspaceId } from './paths';
import type { BrainFiles } from './map';
import type { R2BucketLike } from './r2';
import { type BaseFile, isWholeDiff, type StagedFile, type StagedStatus, stagedFiles, textOf } from './staging';
import type { BrainChange } from './types';

/**
 * One staged path: what the chat did to it, the version it started from (`null`: not there), and the staged bytes' SHA-256
 * and size.
 */
export type StagedEntry = { path: string; status: StagedStatus; base: string | null; sha256?: string; size?: number };

/**
 * A chat's staged change: its entries, the bytes of each added or modified file, and `version`, the manifest's R2 etag (a
 * decision drops only the set that the person saw).
 */
export type ChatStaged = {
  entries: StagedEntry[];
  files: Map<string, Uint8Array>;
  version?: string;
  /** Paths the manifest names whose staged file R2 does not have as named: left out of `entries`. */
  missing?: string[];
};

/** The folders of the brain that a chat may change, with CLAUDE.md, as madison-agentd's staging (overlay.ts BRAIN_PATHS). */
const STAGEABLE_FOLDERS = ['knowledge', 'assets', 'skills'] as const;

const SETTINGS = 'madison.yaml';
/** The file that Madison reads in every chat: a chat changes it and never removes it. */
export const MASTER_FILE = 'CLAUDE.md';
const isEnvFile = (path: string) => /(^|\/)[^/]*\.env(\.[^/]*)?$/i.test(path);

/**
 * Whether a chat may stage this path: a brain path (paths.ts) that is CLAUDE.md or a file in one of the three folders of
 * madison-agentd's staging, and not a settings or env file (the zip import skips both: a file of settings can hold a secret).
 */
export function stageablePath(path: string): boolean {
  try {
    checkBrainPath(path);
  } catch {
    return false;
  }
  if (path === SETTINGS || isEnvFile(path)) return false;
  // CLAUDE.md is one file; the other three are folders.
  return path === MASTER_FILE || STAGEABLE_FOLDERS.some((top) => path.startsWith(`${top}/`));
}

/** A chat id as it may name an R2 prefix: the object's own rule for a chat id (infra/worker/src/config.ts PLAIN_ID). */
const checkChatId = (chatId: string): string => {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(chatId)) throw new Error('the chat id does not name a staged change');
  return chatId;
};

const rootOf = (workspaceId: string, chatId: string): string => `ws/${checkWorkspaceId(workspaceId)}/chat-staged/${checkChatId(chatId)}/`;
const brainKey = (workspaceId: string, path: string): string => `ws/${checkWorkspaceId(workspaceId)}/brain/${checkBrainPath(path)}`;

/** A Worker has six connections open at a time. */
const READS_AT_ONCE = 6;

const STATUSES: readonly StagedStatus[] = ['added', 'modified', 'deleted'];

function parseManifest(text: string): StagedEntry[] {
  const parsed = JSON.parse(text) as { version?: unknown; files?: unknown };
  if (parsed.version !== 1 || !Array.isArray(parsed.files)) throw new Error('the staged manifest is not one this Madison reads');
  return parsed.files.map((raw) => {
    const entry = raw as { path?: unknown; status?: unknown; base?: unknown; sha256?: unknown; size?: unknown };
    if (typeof entry.path !== 'string' || !stageablePath(entry.path)) throw new Error('the staged manifest has a path that is not staged');
    if (!STATUSES.includes(entry.status as StagedStatus)) throw new Error('the staged manifest has an unknown status');
    if (entry.base !== null && typeof entry.base !== 'string') throw new Error('the staged manifest has a bad base');
    const sha = typeof entry.sha256 === 'string' && /^[0-9a-f]{64}$/.test(entry.sha256) ? entry.sha256 : undefined;
    const size = Number.isSafeInteger(entry.size) && (entry.size as number) >= 0 ? (entry.size as number) : undefined;
    return {
      path: entry.path,
      status: entry.status as StagedStatus,
      base: entry.base,
      ...(sha ? { sha256: sha } : {}),
      ...(size !== undefined ? { size } : {}),
    };
  });
}

/** Every key under a prefix. */
async function keysUnder(bucket: R2BucketLike, prefix: string): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, ...(cursor ? { cursor } : {}), limit: 1000 });
    keys.push(...page.objects.map((object) => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys;
}

/** The staged entries and the manifest's version, without the files' bytes; null when the chat staged nothing. */
export async function readStagedEntries(
  bucket: R2BucketLike,
  workspaceId: string,
  chatId: string,
): Promise<{ entries: StagedEntry[]; version: string } | null> {
  const manifest = await bucket.get(`${rootOf(workspaceId, chatId)}manifest.json`);
  if (!manifest) return null;
  return { entries: parseManifest(new TextDecoder().decode(await manifest.arrayBuffer())), version: manifest.etag };
}

/** What the chat staged, or null when it staged nothing. A file that R2 does not have as the manifest names it leaves the set. */
export async function readChatStaged(bucket: R2BucketLike, workspaceId: string, chatId: string): Promise<ChatStaged | null> {
  const root = rootOf(workspaceId, chatId);
  const head = await readStagedEntries(bucket, workspaceId, chatId);
  if (!head) return null;
  // A file gone from under its manifest, or with other bytes than it names (a turn's write that failed partway), leaves
  // the set: the person is never asked to publish bytes the card did not show, and the rest of the set still works.
  const read = await inLanes(head.entries, READS_AT_ONCE, async (entry) => {
    if (entry.status === 'deleted') return null;
    const object = await bucket.get(`${root}files/${entry.path}`);
    if (!object) return null;
    const data = new Uint8Array(await object.arrayBuffer());
    return entry.sha256 === undefined || (await sha256Hex(data)) === entry.sha256 ? data : null;
  });
  const files = new Map<string, Uint8Array>();
  const entries: StagedEntry[] = [];
  const missing: string[] = [];
  for (const [index, entry] of head.entries.entries()) {
    const data = read[index];
    if (data) files.set(entry.path, data);
    if (data || entry.status === 'deleted') entries.push(entry);
    else missing.push(entry.path);
  }
  return { entries, files, version: head.version, ...(missing.length > 0 ? { missing } : {}) };
}

/**
 * Keeps what the chat staged in place of what it staged before: the files first (a file staged before with the same bytes
 * is not written again), the manifest last (a reader sees the old set or the new one), then the files of the old set that
 * the new one does not have. Nothing staged: all of it goes.
 * With `ifVersion`, only over that manifest version (`null`: none): a set that a decision changed or dropped meanwhile is
 * not replaced by one that names its gone files (it throws). With `signal`, nothing is written once it is aborted. Gives the version of
 * the set that is staged now (`null`: none).
 */
export async function writeChatStaged(
  bucket: R2BucketLike,
  workspaceId: string,
  chatId: string,
  staged: ChatStaged,
  options: { ifVersion?: string | null; signal?: AbortSignal } = {},
): Promise<string | null> {
  const root = rootOf(workspaceId, chatId);
  const late = () => {
    if (options.signal?.aborted) throw new Error('the staging took too long');
  };
  late();
  const read = await readStagedEntries(bucket, workspaceId, chatId);
  const version = options.ifVersion !== undefined ? options.ifVersion : (read?.version ?? null);
  if ((read?.version ?? null) !== version) throw new Error("the chat's staged set changed meanwhile");
  if (staged.entries.length === 0) {
    if (version !== null) await dropChatStaged(bucket, workspaceId, chatId, version);
    return null;
  }
  const earlier = new Map((read?.entries ?? []).map((entry) => [entry.path, entry]));
  const keep = new Set<string>([`${root}manifest.json`]);
  for (const entry of staged.entries) {
    if (!stageablePath(entry.path)) throw new Error(`${entry.path} is not a path a chat stages`);
    if (entry.status === 'deleted') continue;
    const key = `${root}files/${entry.path}`;
    const was = earlier.get(entry.path);
    const same = was !== undefined && was.status !== 'deleted' && was.sha256 !== undefined && was.sha256 === entry.sha256;
    keep.add(key);
    const data = staged.files.get(entry.path);
    // A file staged before with these bytes, and given with none (kept, its R2 bytes checked), stays as it is in R2.
    if (same && !data) continue;
    if (!data) throw new Error(`${entry.path} is staged with no bytes`);
    late();
    await bucket.put(key, data);
  }
  late();
  const written = await bucket.put(`${root}manifest.json`, JSON.stringify({ version: 1, files: staged.entries }), {
    onlyIf: version === null ? new Headers({ 'if-none-match': '*' }) : { etagMatches: version },
  });
  if (!written) throw new Error("the chat's staged set changed meanwhile");
  const stale = (await keysUnder(bucket, root)).filter((key) => !keep.has(key));
  for (let i = 0; i < stale.length; i += 1000) await bucket.delete(stale.slice(i, i + 1000));
  return written.etag;
}

/**
 * Forgets what the chat staged (rejected, published, or the chat deleted). With `ifVersion`, only the set of that manifest
 * version: a set that a turn staged again since stays. Gives whether it dropped.
 */
export async function dropChatStaged(bucket: R2BucketLike, workspaceId: string, chatId: string, ifVersion?: string): Promise<boolean> {
  const root = rootOf(workspaceId, chatId);
  if (ifVersion !== undefined) {
    const now = await bucket.head(`${root}manifest.json`);
    if (!now || now.etag !== ifVersion) return false;
  }
  const keys = await keysUnder(bucket, root);
  // The manifest first: a reader then sees nothing staged, never a manifest whose files are gone.
  const manifest = keys.filter((key) => key === `${root}manifest.json`);
  if (manifest.length > 0) await bucket.delete(manifest);
  const rest = keys.filter((key) => key !== `${root}manifest.json`);
  for (let i = 0; i < rest.length; i += 1000) await bucket.delete(rest.slice(i, i + 1000));
  return true;
}

/**
 * Removes the staged entries that the brain now has as staged: a file with the staged bytes (by the store's SHA-256), or a
 * removal of a file that is gone. For a publish that a turn's new staging crossed: what was published is no change any more,
 * and what the turn staged after it stays.
 */
export async function pruneChatStaged(bucket: R2BucketLike, workspaceId: string, chatId: string, signal?: AbortSignal): Promise<void> {
  const root = rootOf(workspaceId, chatId);
  const staged = await readStagedEntries(bucket, workspaceId, chatId);
  if (!staged) return;
  const brain = await brainBase(bucket, workspaceId);
  const done = (entry: StagedEntry): boolean => {
    const now = brain.get(entry.path);
    return entry.status === 'deleted' ? !now : now?.sha256 != null && now.sha256 === entry.sha256;
  };
  const left = staged.entries.filter((entry) => !done(entry));
  if (left.length === staged.entries.length || signal?.aborted) return;
  if (left.length === 0) {
    await dropChatStaged(bucket, workspaceId, chatId, staged.version);
    return;
  }
  // Only over the manifest it read: a turn that staged again meanwhile wins.
  const written = await bucket.put(`${root}manifest.json`, JSON.stringify({ version: 1, files: left }), {
    onlyIf: { etagMatches: staged.version },
  });
  if (!written || signal?.aborted) return;
  // Not under a set that a turn staged since (its files may be at these paths again).
  if ((await bucket.head(`${root}manifest.json`))?.etag !== written.etag) return;
  const gone = staged.entries.filter((entry) => done(entry) && entry.status !== 'deleted').map((entry) => `${root}files/${entry.path}`);
  if (gone.length > 0) await bucket.delete(gone);
}

/**
 * The publish of what the chat staged, over the versions it started from (the store refuses a file changed meanwhile).
 * `over` (compareStaged): the versions that replace those, and the entries that the brain already has as staged.
 */
export function chatStagedChange(
  staged: ChatStaged,
  meta: Pick<BrainChange, 'author' | 'subject' | 'sessionId'>,
  over: { base: ReadonlyMap<string, string | null>; done: ReadonlySet<string> } = { base: new Map(), done: new Set() },
): BrainChange {
  const writes: BrainChange['writes'] = [];
  const deletes: string[] = [];
  const base: BrainChange['base'] = {};
  for (const entry of staged.entries) {
    if (over.done.has(entry.path)) continue;
    base[entry.path] = over.base.has(entry.path) ? over.base.get(entry.path)! : entry.base;
    if (entry.status === 'deleted') deletes.push(entry.path);
    else writes.push({ path: entry.path, data: staged.files.get(entry.path)! });
  }
  return { writes, deletes, base, source: 'chat', ...meta };
}

// ---- A file that someone changed after the chat started its edit

/** A staged file next to the brain's file as it is now. `now`: the brain's version (`null`: not there). `whole`: the diff shows all of it. */
export type ChangedStagedFile = StagedFile & { now: string | null; whole: boolean };

/**
 * What a person must look at before a publish: the files changed meanwhile, for the staged set of `version`. No files: only the
 * staged set is another one than the person saw.
 */
export type StagedConflict = { version: string | null; files: ChangedStagedFile[] };

/** What a person saw when they chose to publish over it: the staged set, and the brain's version of each changed file. */
export type SeenConflict = { version: string | null; files: Record<string, string | null> };

/** The most text of all the diffs of one conflict: past it, a file is named with no diff. */
const CONFLICT_DIFF_MAX = 400_000;

/**
 * The staged set against the brain as it is now, before a publish.
 * - `conflict`: the files that changed since the chat started from them, each with the diff from the brain's file now to the
 *   chat's edit; null when there are none, or when the person saw exactly these versions of them (`seen`). A `seen` of another
 *   staged set is always a conflict: the person did not see what would be published.
 * - `over`, for chatStagedChange: the versions the person saw, and the entries that the brain already has as staged.
 * The versions are read before the bytes: a file that changes in between is refused by the publish, never replaced unseen.
 */
export async function compareStaged(
  brain: BrainFiles,
  staged: ChatStaged,
  seen: SeenConflict | null = null,
): Promise<{ conflict: StagedConflict | null; over: { base: Map<string, string | null>; done: Set<string> } }> {
  const current = await brain.list();
  const version = staged.version ?? null;
  const over = { base: new Map<string, string | null>(), done: new Set<string>() };
  const changed: Array<{ entry: StagedEntry; now: string | null }> = [];
  for (const entry of staged.entries) {
    const file = current.get(entry.path);
    const now = file?.etag ?? null;
    if (now === entry.base) continue;
    const same = entry.status === 'deleted' ? !file : !!file?.sha256 && file.sha256 === entry.sha256;
    if (same) over.done.add(entry.path);
    else changed.push({ entry, now });
  }
  const sawSet = seen === null || seen.version === version;
  const saw = ({ entry, now }: (typeof changed)[number]) =>
    seen !== null && Object.hasOwn(seen.files, entry.path) && seen.files[entry.path] === now;
  if (sawSet && changed.every(saw)) {
    for (const { entry, now } of changed) over.base.set(entry.path, now);
    return { conflict: null, over };
  }
  let reads = DIFF_READ_MAX;
  let text = CONFLICT_DIFF_MAX;
  const files: ChangedStagedFile[] = [];
  for (const { entry, now } of changed) {
    const none = { ...noDiff(entry), now, whole: false };
    const after = entry.status === 'deleted' ? null : (staged.files.get(entry.path) ?? null);
    const size = current.get(entry.path)?.size ?? 0;
    if (text <= 0 || size > Math.min(DIFF_SIDE_MAX, reads) || (after?.length ?? 0) > DIFF_SIDE_MAX) {
      files.push(none);
      continue;
    }
    const before = now === null ? null : await brain.getAtMost(entry.path, DIFF_SIDE_MAX);
    if (before === 'too-big') {
      files.push(none);
      continue;
    }
    reads -= before?.length ?? 0;
    const [file] = stagedFiles(
      before ? new Map([[entry.path, { data: before, etag: now ?? '' }]]) : new Map<string, BaseFile>(),
      after ? new Map([[entry.path, after]]) : new Map<string, Uint8Array>(),
    );
    // No diff: the two are the same after all (a file with no SHA-256 of the store's).
    if (!file) files.push({ path: entry.path, status: entry.status, additions: 0, deletions: 0, diff: '', now, whole: true });
    else files.push({ ...file, now, whole: isWholeDiff(file.diff) });
    text -= file?.diff.length ?? 0;
  }
  return { conflict: { version, files }, over };
}

// ---- The chat's card: each staged file with its diff against the brain as it is now

/** Past this size on one side, a file gets no diff (as staging.ts MAX_DIFF_BYTES): its bytes are not read for it. */
const DIFF_SIDE_MAX = 1024 * 1024;
/** The most bytes of the brain read for the diffs of one card: past it, the rest get no diff. */
const DIFF_READ_MAX = 8 * 1024 * 1024;

const noDiff = (entry: StagedEntry): StagedFile => ({
  path: entry.path,
  status: entry.status,
  additions: 0,
  deletions: 0,
  diff: `File ${entry.path} ${entry.status}: too big to show a diff`,
});

/**
 * The card's files: each staged entry with its diff against the brain's file now (a file changed since shows that change too,
 * and its publish is refused). The brain's bytes are read only for a file small enough to diff, within a budget, so a staged
 * change of big files never fills the Worker's memory. The small files are read first: a big one takes no diff from them.
 */
async function cardFiles(bucket: R2BucketLike, workspaceId: string, chatId: string, staged: ChatStaged): Promise<StagedFile[]> {
  let budget = DIFF_READ_MAX;
  const shown = new Map<string, StagedFile>();
  // A removal has no size, so it comes last.
  const weight = (entry: StagedEntry) => (entry.status === 'deleted' ? Number.MAX_SAFE_INTEGER : (entry.size ?? 0));
  for (const entry of [...staged.entries].sort((a, b) => weight(a) - weight(b))) {
    let after = entry.status === 'deleted' ? null : (staged.files.get(entry.path) ?? null);
    if (entry.status !== 'deleted' && !after) {
      // Kept from an earlier turn, not read again: its staged bytes, if small enough to diff.
      const key = `${rootOf(workspaceId, chatId)}files/${entry.path}`;
      const head = await bucket.head(key);
      if (!head || head.size > DIFF_SIDE_MAX || head.size > budget) {
        shown.set(entry.path, noDiff(entry));
        continue;
      }
      const object = await bucket.get(key);
      if (!object) {
        shown.set(entry.path, noDiff(entry));
        continue;
      }
      after = new Uint8Array(await object.arrayBuffer());
      budget -= after.length;
    }
    if (after && after.length > DIFF_SIDE_MAX) {
      shown.set(entry.path, noDiff(entry));
      continue;
    }
    const base = new Map<string, BaseFile>();
    if (entry.base !== null) {
      const key = brainKey(workspaceId, entry.path);
      const head = await bucket.head(key);
      if (head && (head.size > DIFF_SIDE_MAX || head.size > budget)) {
        shown.set(entry.path, noDiff(entry));
        continue;
      }
      const object = head ? await bucket.get(key) : null;
      if (object) {
        const data = new Uint8Array(await object.arrayBuffer());
        budget -= data.length;
        base.set(entry.path, { data, etag: entry.base });
      }
    }
    const [file] = stagedFiles(base, after ? new Map([[entry.path, after]]) : new Map<string, Uint8Array>());
    // The status is the staged one (the brain may have changed since); no diff when the brain now has the same bytes.
    shown.set(
      entry.path,
      file ? { ...file, status: entry.status } : { path: entry.path, status: entry.status, additions: 0, deletions: 0, diff: '' },
    );
  }
  return staged.entries.map((entry) => shown.get(entry.path) ?? noDiff(entry));
}

// ---- After a chat's run: its copy against the brain (infra/worker/src/brain-copy.ts reads the copy)

/** The brain's files: each path's R2 version and SHA-256 (null: the store wrote none). */
export type BrainBase = Map<string, { etag: string; sha256: string | null }>;

/** The most files staged at once, as the store publishes at most so many in one change. */
const MAX_STAGED = 1000;
/**
 * The most bytes one chat keeps staged. The storage caps are checked at the publish; this keeps a run that writes much
 * from filling R2 outside them before anyone decides, and keeps the staged files in one Workers RPC to the app (32 MiB).
 */
const MAX_STAGED_BYTES = 24 * 1024 * 1024;
/** The most bytes that all chats of a workspace keep staged. They are not in its storage cap, which counts the brain. */
export const MAX_WORKSPACE_STAGED_BYTES = 200 * 1024 * 1024;
/** Past this size, a brain file with no SHA-256 of the store's is not read to compare it: it counts as different. */
const COMPARE_READ_MAX = 25 * 1024 * 1024;

const sha256Hex = async (data: Uint8Array): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

/**
 * The brain's files and versions now. As the store's own `list()` reads them (r2.ts), without the store, so that the Worker
 * that runs the sandboxes does not bundle it.
 */
export async function brainBase(bucket: R2BucketLike, workspaceId: string): Promise<BrainBase> {
  const prefix = `ws/${checkWorkspaceId(workspaceId)}/brain/`;
  const base: BrainBase = new Map();
  let cursor: string | undefined;
  for (;;) {
    const page = await bucket.list({ prefix, cursor, limit: 1000, include: ['customMetadata'] });
    for (const object of page.objects) {
      if (!object.key.startsWith(prefix)) continue;
      const path = object.key.slice(prefix.length);
      try {
        if (checkBrainPath(path) !== path) continue;
      } catch {
        continue;
      }
      const sha = object.customMetadata?.sha256;
      base.set(path, { etag: object.etag, sha256: sha && /^[0-9a-f]{64}$/.test(sha) ? sha : null });
    }
    if (!page.truncated || !page.cursor) return base;
    cursor = page.cursor;
  }
}

/** The bytes that the workspace's other chats keep staged now. */
async function stagedByOthers(bucket: R2BucketLike, workspaceId: string, chatId: string): Promise<number> {
  const own = rootOf(workspaceId, chatId);
  let bytes = 0;
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: `ws/${checkWorkspaceId(workspaceId)}/chat-staged/`, cursor, limit: 1000 });
    for (const object of page.objects) if (!object.key.startsWith(own)) bytes += object.size;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return bytes;
}

/** The SHA-256 of a brain file now, from the store's metadata or its bytes; null when it cannot be known cheaply. */
async function brainSha(bucket: R2BucketLike, workspaceId: string, path: string, entry: { sha256: string | null }): Promise<string | null> {
  if (entry.sha256) return entry.sha256;
  const key = brainKey(workspaceId, path);
  const head = await bucket.head(key);
  if (!head || head.size > COMPARE_READ_MAX) return null;
  const object = await bucket.get(key);
  return object ? sha256Hex(new Uint8Array(await object.arrayBuffer())) : null;
}

export type StageResult = {
  /** For the chat's card (`session.staged`), as madison-agentd's StagedFile. */
  files: StagedFile[];
  /** The version of the staged set that `files` shows: an approve names it. Null when nothing is staged. */
  version: string | null;
  /** Whether the run removed CLAUDE.md: that is not staged. */
  masterKept: boolean;
  /** Changed paths that were not staged: outside the four folders, a settings or env file, unreadable, or past the limit. */
  skipped: string[];
  /** Whether anything is or was staged: the chat gets a `session.staged` event then. */
  changed: boolean;
  /** Whether a change that this chat may stage was not kept: too much is staged, or its bytes could not be read. */
  lost: boolean;
  /** Changed pages that were not kept because they are not plain text. */
  notText: string[];
};

/**
 * Stages what a chat's run changed, over what the chat staged before.
 * - `base`: the brain's versions when the run's copy was made; `before` and `copy`: each regular file of the copy with its
 *   SHA-256, right after it was made (with the chat's staged files on top) and after the run; `read`: a file's bytes after
 *   the run, null when it cannot be read.
 * - Only a path that the run changed (`before` against `copy`), or that the chat staged earlier, is looked at: a file that
 *   the copy lacked from the start (a mount that did not show it) is never taken for a removal.
 * - A path whose bytes are the brain's now (put back, or published meanwhile) is not staged. Else it is staged with the
 *   version it first started from: a file someone changed since is refused at the publish.
 */
export async function stageChat(
  bucket: R2BucketLike,
  workspaceId: string,
  chatId: string,
  input: {
    base: BrainBase;
    before: ReadonlyMap<string, string>;
    copy: ReadonlyMap<string, string>;
    read: (path: string) => Promise<Uint8Array | null>;
    /** Aborted at the caller's deadline: nothing is written after it. */
    signal?: AbortSignal;
    /** The staged files laid on the copy at its start, read back from R2 with the bytes their manifest names. */
    overlaid?: ReadonlySet<string>;
  },
): Promise<StageResult> {
  const { base, before, copy } = input;
  const overlaid = input.overlaid ?? new Set<string>();
  const earlier = await readStagedEntries(bucket, workspaceId, chatId);
  const earlierOf = new Map((earlier?.entries ?? []).map((entry) => [entry.path, entry]));
  const firstBase = new Map((earlier?.entries ?? []).map((entry) => [entry.path, entry.base]));
  const ranChanged = [...new Set([...before.keys(), ...copy.keys()])].filter((path) => before.get(path) !== copy.get(path));
  const candidates = [...new Set([...ranChanged, ...firstBase.keys()])].sort();
  const current = await brainBase(bucket, workspaceId);
  const skipped: string[] = [];
  const entries: StagedEntry[] = [];
  const files = new Map<string, Uint8Array>();
  let bytes = 0;
  // For new bytes only: what this chat staged before stays, also when other chats took the room since.
  const room = MAX_WORKSPACE_STAGED_BYTES - (await stagedByOthers(bucket, workspaceId, chatId));
  let lost = false;
  const notText: string[] = [];
  let masterKept = false;
  for (const path of candidates) {
    if (!stageablePath(path)) {
      skipped.push(path);
      continue;
    }
    const now = copy.get(path) ?? null;
    const brainNow = current.get(path) ?? null;
    if (!now && !brainNow) continue;
    // Removed in an earlier turn, and not touched by this one: still that removal. What is at the path in the run's folder then is not
    // the chat's: Madison's default shows there once the company's own file is gone.
    const removed = earlierOf.get(path);
    if (removed?.status === 'deleted' && before.get(path) === copy.get(path)) {
      if (!brainNow || path === MASTER_FILE) continue;
      if (entries.length >= MAX_STAGED) {
        lost = true;
        skipped.push(path);
      } else entries.push(removed);
      continue;
    }
    const brainNowSha = brainNow ? await brainSha(bucket, workspaceId, path, brainNow) : null;
    if (now && brainNowSha === now) continue;
    if (entries.length >= MAX_STAGED) {
      lost = true;
      skipped.push(path);
      continue;
    }
    // The version the change starts from: the one the chat first started from; but if the brain holds now exactly what
    // this run started from and what the chat had staged (a publish of the chat's own staged file meanwhile), the brain's
    // version now: no one's change is lost, and the publish is not refused for the chat's own edit.
    const kept = earlierOf.get(path);
    const ownPublished = brainNow !== null && brainNowSha !== null && brainNowSha === before.get(path) && kept?.sha256 === brainNowSha;
    // The chat's own staged removal, published meanwhile: the path is not there, as when it started.
    const ownRemoved = brainNow === null && kept?.status === 'deleted';
    const startBase = ownPublished
      ? brainNow.etag
      : ownRemoved
        ? null
        : firstBase.has(path)
          ? (firstBase.get(path) ?? null)
          : (base.get(path)?.etag ?? null);
    if (now && kept && kept.status !== 'deleted' && kept.sha256 === now && before.get(path) === now && overlaid.has(path)) {
      // Staged before with these bytes, and not changed since: kept as it is, with no read back from the sandbox.
      const size = kept.size ?? 0;
      if (bytes + size > MAX_STAGED_BYTES) {
        lost = true;
        skipped.push(path);
        continue;
      }
      bytes += size;
      entries.push({ ...kept, status: startBase === null ? 'added' : 'modified', base: startBase });
      continue;
    }
    if (!now) {
      // Removed in the copy: only a file that was there can be removed.
      if (startBase === null) continue;
      if (path === MASTER_FILE) masterKept = true;
      else entries.push({ path, status: 'deleted', base: startBase });
      continue;
    }
    const data = await input.read(path);
    // A page of the brain that is no plain text: the card could not show a person what is in it.
    const hidden = data !== null && path.endsWith('.md') && textOf(data) === null;
    if (data === null || hidden || bytes + data.length > Math.min(MAX_STAGED_BYTES, room)) {
      if (hidden) notText.push(path);
      else lost = true;
      skipped.push(path);
      // What the chat staged of it before stays, unless the brain has just that now.
      if (kept?.sha256 && kept.status !== 'deleted' && kept.sha256 !== brainNowSha && bytes + (kept.size ?? 0) <= MAX_STAGED_BYTES) {
        bytes += kept.size ?? 0;
        entries.push({ ...kept, status: startBase === null ? 'added' : 'modified', base: startBase });
      }
      continue;
    }
    bytes += data.length;
    files.set(path, data);
    entries.push({
      path,
      status: startBase === null ? 'added' : 'modified',
      base: startBase,
      sha256: await sha256Hex(data),
      size: data.length,
    });
  }
  const staged: ChatStaged = { entries, files };
  const version = await writeChatStaged(bucket, workspaceId, chatId, staged, {
    ifVersion: earlier?.version ?? null,
    signal: input.signal,
  });
  const shown = entries.length > 0 ? await cardFiles(bucket, workspaceId, chatId, staged) : [];
  return { files: shown, version, masterKept, skipped, changed: entries.length > 0 || earlier !== null, lost, notText };
}

/** The chat's card again: what is staged now, with its diffs and its version. */
export async function stagedCard(
  bucket: R2BucketLike,
  workspaceId: string,
  chatId: string,
): Promise<{ files: StagedFile[]; version: string | null }> {
  const staged = await readStagedEntries(bucket, workspaceId, chatId);
  if (!staged) return { files: [], version: null };
  const set = { entries: staged.entries, files: new Map<string, Uint8Array>() };
  return { files: await cardFiles(bucket, workspaceId, chatId, set), version: staged.version };
}

/** What the chat has staged now, for the set-up's Brain step: each path and what was done to it (no bytes are read), and its version. */
export async function stagedPaths(
  bucket: R2BucketLike,
  workspaceId: string,
  chatId: string,
): Promise<{ files: Array<{ path: string; status: StagedStatus }>; version: string | null }> {
  const staged = await readStagedEntries(bucket, workspaceId, chatId);
  return { files: (staged?.entries ?? []).map(({ path, status }) => ({ path, status })), version: staged?.version ?? null };
}
