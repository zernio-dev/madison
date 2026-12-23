import { AsyncLocalStorage } from 'node:async_hooks';
import { and, count, eq, getTableName, gt, notLike, sql } from 'drizzle-orm';
import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { reportError } from '@madison/errors';
import { logger } from '@madison/core/logger';
import { isWorkspaceDeleted } from '../../db/workspace-deleted';
import { madisonChatSessions } from '../../db/schema/madison-chat-sessions';
import { madisonAudit, madisonMembers, madisonWorkspaces } from '../../db/schema/madison-tenancy';
import { ApiError } from '../../api/errors';
import { ErrorCodes } from '../../api/error-codes';
import { recordAudit } from '../audit-log';
import { withCleanErrors } from '../stored-errors';
import type { MadisonDb, MadisonQueries } from '../types';
import type { StoredChatEvent } from '../workspace-chat-rpc';
import { EXPORT_REDACTED, STAFF_AUDIT, WORKSPACE_TABLES, workspaceColumn } from './tables';
import { zipStream, type ZipInput } from '../brain/store/zip';
import type { WorkspaceBrain } from './stores';

/**
 * Runs `run` with the database of one workspace: `withWorkspace` of db/client.ts (in a hosted Madison one transaction, held by
 * row-level security to that workspace), or a plain database in a test.
 */
export type InWorkspace = <T>(workspaceId: string, run: (db: MadisonDb) => Promise<T>) => Promise<T>;

/**
 * Who may export or delete a workspace. `member-row`: a hosted workspace, whose owner is the member with role `owner` in
 * `madison_members`. `install-owner`: a self-hosted install, which has one person, already checked by its sign-in.
 */
export type OwnerCheck = { kind: 'member-row'; userId: string } | { kind: 'install-owner'; userId: string };

/** Throws 403 unless `check` is the workspace's owner. */
export async function assertOwner(db: MadisonQueries, workspaceId: string, check: OwnerCheck): Promise<void> {
  if (check.kind === 'install-owner') return;
  const [member] = await db
    .select({ role: madisonMembers.role })
    .from(madisonMembers)
    .where(and(eq(madisonMembers.organizationId, workspaceId), eq(madisonMembers.userId, check.userId)))
    .limit(1);
  if (member?.role !== 'owner')
    throw new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message: 'Only the owner of the workspace can do this' });
}

type Row = Record<string, unknown>;

/** The rows of the workspace in `table` that an export has: all but staff's audit rows. The workspace's own row has its id in `id`. */
const rowsOf = (table: PgTable, workspaceId: string) =>
  table === madisonWorkspaces
    ? eq(madisonWorkspaces.id, workspaceId)
    : and(eq(workspaceColumn(table), workspaceId), table === madisonAudit ? notLike(madisonAudit.action, STAFF_AUDIT) : undefined);

/** The tables of an export, in their order in the zip. */
const EXPORT_TABLES: readonly PgTable[] = [madisonWorkspaces, ...WORKSPACE_TABLES];

/** The most rows of one file of the zip, and about the most bytes of them: what an export holds at a time. One bigger row is a file of its own. */
const PAGE_ROWS = 500;
const PAGE_BYTES = 2 * 1024 * 1024;

const primaryKeyOf = (table: PgTable): PgColumn[] => {
  const { columns, primaryKeys } = getTableConfig(table);
  // The columns of a `primaryKey({ columns })` are stand-ins that know no SQL type: the table's own ones do.
  const named = primaryKeys[0]?.columns.map(({ name }) => columns.find((column) => column.name === name)!);
  const key = named ?? columns.filter((column) => column.primary);
  if (key.length === 0) throw new Error(`${getTableName(table)} has no primary key`);
  return key;
};

const encoder = new TextEncoder();
/** JSON of a list, one item on a line, with no other space: its size follows the size of its items. Dates are ISO text, as JSON does; a bigint is text, which JSON has no number for. */
const listJson = (items: unknown[]): Uint8Array =>
  encoder.encode(
    items.length === 0
      ? '[]'
      : `[\n${items.map((item) => JSON.stringify(item, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value))).join(',\n')}\n]`,
  );

/** Where the next part of a table starts: after this primary key. `limit`: how many rows it looks at, few where the rows are big. */
type RowCursor = { key: string[]; limit: number };

/** A part of a list as a file of the zip: its bytes, how many items it has, and where the next part starts (null at the end). */
type Part<Cursor> = { data: Uint8Array; count: number; next: Cursor | null };

/**
 * The next rows of `table` after the primary key `after`, without the values of EXPORT_REDACTED and raw errors. Postgres first says
 * how big each row is, so that a part has as many as PAGE_BYTES takes. The key goes as text: a time in it keeps its microseconds.
 */
async function readRows({
  db,
  workspaceId,
  table,
  after,
}: {
  db: MadisonQueries;
  workspaceId: string;
  table: PgTable;
  after: RowCursor | null;
}): Promise<Part<RowCursor>> {
  const limit = after?.limit ?? PAGE_ROWS;
  const name = getTableName(table);
  const key = primaryKeyOf(table);
  const columns = sql.join(key, sql`, `);
  const values = (texts: string[]) =>
    sql.join(
      key.map((column, i) => sql`${texts[i]}::${sql.raw(column.getSQLType())}`),
      sql`, `,
    );
  const rest = and(rowsOf(table, workspaceId), after ? sql`(${columns}) > (${values(after.key)})` : undefined);
  const keyText = sql<string[]>`array[${sql.join(
    key.map((column) => sql`${column}::text`),
    sql`, `,
  )}]`;
  const upTo = (texts: string[]) => and(rest, sql`(${columns}) <= (${values(texts)})`);
  // The keys alone first: with a limit, Postgres can work out the size of every row that is left before it drops them.
  const keys = await db
    .select({ key: keyText })
    .from(table)
    .where(rest)
    .orderBy(...key)
    .limit(limit);
  const end = keys.at(-1)?.key;
  if (!end) return { data: listJson([]), count: 0, next: null };
  const sizes = await db
    .select({ key: keyText, bytes: sql`octet_length(${table}::text)`.mapWith(Number) })
    .from(table)
    .where(upTo(end))
    .orderBy(...key);
  let taken = 0;
  for (let bytes = 0; taken < sizes.length; taken += 1) {
    bytes += sizes[taken]!.bytes;
    if (taken > 0 && bytes > PAGE_BYTES) break;
  }
  // Rows can go away between two reads: with none left up to `end`, the next part starts after it.
  const last = sizes[taken - 1]?.key ?? end;
  const found: Row[] = await db
    .select()
    .from(table)
    .where(upTo(last))
    .orderBy(...key);
  const redacted = EXPORT_REDACTED[name] ?? [];
  const rows = found.map((row) =>
    withCleanErrors(name, Object.fromEntries(Object.entries(row).filter(([column]) => !redacted.includes(column)))),
  );
  const more = taken < sizes.length || keys.length === limit;
  return {
    data: listJson(rows),
    count: rows.length,
    next: more ? { key: last, limit: Math.min(PAGE_ROWS, Math.max(taken, 1) * 4) } : null,
  };
}

/** The files of a list that is read part by part: `<path>.json`, then `<path>.2.json` and so on. Each is read when its turn in the zip comes. */
async function* partFiles<Cursor>({
  path,
  modified,
  read,
  counted = () => {},
}: {
  path: string;
  modified: Date;
  read: (after: Cursor | null) => Promise<Part<Cursor>>;
  counted?: (count: number) => void;
}): AsyncGenerator<ZipInput> {
  let after: Cursor | null = null;
  for (let part = 1; part === 1 || after !== null; part += 1) {
    const { data, count, next }: Part<Cursor> = await read(after);
    after = next;
    // The end of a list whose last part was full.
    if (part > 1 && count === 0 && next === null) return;
    counted(count);
    yield { path: `${path}${part === 1 ? '' : `.${part}`}.json`, data, modified };
  }
}

/** The next events of a chat, without raw errors: the messages, the answers and the steps. The store gives about 4 MB at a time. */
async function readEvents(chatEvents: (after: number) => Promise<StoredChatEvent[]>, after: number | null): Promise<Part<number>> {
  const events = await chatEvents(after ?? 0);
  const last = events.at(-1)?.seq;
  if (last !== undefined && last <= (after ?? 0)) throw new Error('The events of a chat do not go on');
  return {
    data: listJson(events.map((event) => withCleanErrors('madison_chat_events', { ...event }))),
    count: events.length,
    next: last ?? null,
  };
}

/** A hosted workspace starts one export in this time: each reads all its rows and its chats once. */
const EXPORT_EVERY_MS = 60 * 1000;

/** Throws 429 when an export of the workspace started just before; else notes this one. The lock lets no two pass at once. */
async function startExport(db: MadisonQueries, workspaceId: string, userId: string): Promise<void> {
  await db.select({ id: madisonWorkspaces.id }).from(madisonWorkspaces).where(eq(madisonWorkspaces.id, workspaceId)).for('update');
  const [recent] = await db
    .select({ id: madisonAudit.id })
    .from(madisonAudit)
    .where(
      and(
        eq(madisonAudit.workspaceId, workspaceId),
        eq(madisonAudit.action, 'workspace.export_started'),
        gt(madisonAudit.createdAt, new Date(Date.now() - EXPORT_EVERY_MS)),
      ),
    )
    .limit(1);
  if (recent)
    throw new ApiError({
      code: ErrorCodes.RATE_LIMITED,
      status: 429,
      message: 'An export of this workspace started less than a minute ago. Try again in a minute.',
    });
  await recordAudit(db, { workspaceId, action: 'workspace.export_started', actorUserId: userId });
}

/** The version of the zip's layout, in its manifest.json. */
const EXPORT_FORMAT_VERSION = 3;
/** Where the export of a hosted workspace has the brain's files. */
const BRAIN_FOLDER = 'brain/';
/** The brain's files between two looks at whether the person is still the owner. */
const FILES_PER_CHECK = 100;

/** A download that stopped, in the log: the person sees no reason, as the answer has started by then. */
function reportStopped(error: unknown): void {
  // The workspace is being deleted, or the person is not its owner any more: no fault.
  if (isWorkspaceDeleted(error) || (error instanceof ApiError && error.status === 403)) return;
  reportError({
    where: 'madison/workspace-exit',
    error,
    text: 'The export of the workspace stopped.',
    log: (line) => logger.error(line),
  });
}

/**
 * The export of one workspace, for its owner: one zip with
 * - `rows/<table>.json`: every row of the workspace in that table, as JSON. A big table goes on in `rows/<table>.2.json` and so on;
 * - `chats/<id>.json`: the events of each chat (its messages, answers and steps), where they are not in Postgres: in a hosted
 *   Madison. A long chat goes on in `chats/<id>.2.json` and so on. A self-hosted one has them in `rows/madison_chat_events.json`;
 * - the brain (left out when the workspace has none): in a hosted Madison its files under `brain/`, each read from the store
 *   when its turn in the zip comes, so that a brain of any size fits a Worker; self-hosted `brain.zip`, as the Brain page
 *   exports it.
 * - `manifest.json`, the last one: the workspace, the time, the number of rows of each table and of chats in the zip, what was left out.
 *
 * Every part is read when its turn in the zip comes, with the owner checked again (for the brain, every 100 files), so that a workspace of any size fits the memory
 * of a Worker: a stop of the download stops the reads, and an owner who is removed gets no more. The audit row (`workspace.exported`)
 * is written before the download starts, with the numbers of then. A hosted workspace starts one export a minute
 * (`workspace.export_started`).
 */
export async function exportWorkspace({
  workspaceId,
  owner,
  inWorkspace,
  brain: openBrain,
  chatEvents,
  now = new Date(),
}: {
  workspaceId: string;
  owner: OwnerCheck;
  inWorkspace: InWorkspace;
  /** The brain, or null without one. */
  brain: () => Promise<WorkspaceBrain | null>;
  /** The next part of a chat's events after `after`, from the store that has them outside Postgres. */
  chatEvents?: (chatId: string, after: number) => Promise<StoredChatEvent[]>;
  now?: Date;
}): Promise<{ name: string; body: ReadableStream<Uint8Array> }> {
  const chatIds = await inWorkspace(workspaceId, async (db) => {
    await assertOwner(db, workspaceId, owner);
    if (owner.kind === 'member-row') await startExport(db, workspaceId, owner.userId);
    if (!chatEvents) return [];
    const found = await db
      .select({ id: madisonChatSessions.id })
      .from(madisonChatSessions)
      .where(eq(madisonChatSessions.workspaceId, workspaceId));
    return found.map(({ id }) => id);
  });
  const brain = await openBrain();
  // The zip is read after this call has ended, by the server that sends it: each read goes back to the request, which has the database.
  const inRequest = AsyncLocalStorage.snapshot();
  const asOwner = <T>(run: (db: MadisonDb) => Promise<T>): Promise<T> =>
    inRequest(() =>
      inWorkspace(workspaceId, async (db) => {
        await assertOwner(db, workspaceId, owner);
        return run(db);
      }),
    );
  await asOwner(async (db) => {
    const rows: Record<string, number> = {};
    for (const table of EXPORT_TABLES) {
      const [found] = await db.select({ count: count() }).from(table).where(rowsOf(table, workspaceId));
      rows[getTableName(table)] = found?.count ?? 0;
    }
    await recordAudit(db, {
      workspaceId,
      action: 'workspace.exported',
      actorUserId: owner.userId,
      detail: { rows, chats: chatIds.length, brain: brain !== null },
    });
  });
  async function* files(): AsyncGenerator<ZipInput> {
    const rows: Record<string, number> = {};
    for (const table of EXPORT_TABLES) {
      const name = getTableName(table);
      rows[name] = 0;
      yield* partFiles<RowCursor>({
        path: `rows/${name}`,
        modified: now,
        read: (after) => asOwner((db) => readRows({ db, workspaceId, table, after })),
        counted: (more) => (rows[name]! += more),
      });
    }
    if (chatEvents)
      for (const chatId of chatIds)
        yield* partFiles<number>({
          path: `chats/${chatId}`,
          modified: now,
          read: async (after) => {
            await asOwner(async () => {});
            return readEvents((from) => inRequest(() => chatEvents(chatId, from)), after);
          },
        });
    if (brain && 'zip' in brain) yield { path: 'brain.zip', data: brain.zip, modified: now };
    else if (brain) {
      let sent = 0;
      for await (const file of brain.files) {
        if (sent++ % FILES_PER_CHECK === 0) await asOwner(async () => {});
        yield { ...file, path: `${BRAIN_FOLDER}${file.path}` };
      }
    }
    const manifest = {
      format: 'madison-workspace-export',
      version: EXPORT_FORMAT_VERSION,
      workspaceId,
      exportedAt: now.toISOString(),
      rows,
      chats: chatIds.length,
      leftOut: { ...EXPORT_REDACTED, madison_audit: [STAFF_AUDIT] },
      notIncluded: ['The images of chat messages'],
      brain: brain ? ('zip' in brain ? 'brain.zip' : BRAIN_FOLDER) : null,
    };
    yield { path: 'manifest.json', data: encoder.encode(JSON.stringify(manifest, null, 2)), modified: now };
  }
  return { name: `${workspaceId}-export-${now.toISOString().slice(0, 10)}.zip`, body: zipStream(files(), reportStopped) };
}
