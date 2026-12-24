import { createHash } from 'node:crypto';
import { ne, sql } from 'drizzle-orm';
import { getDb, withWorkspace } from '@madison/core/db/client';
import { madisonWorkspaces } from '@madison/core/db/schema/madison-tenancy';
import { isWorkspaceDeleted, WorkspaceDeletedError } from '@madison/core/db/workspace-deleted';
import type { R2BucketLike } from '@madison/core/madison/brain/store/r2';
import { restorableSince } from '@madison/core/madison/config';
import { countExpiredChatRoutines, purgeExpiredChatRoutines } from '@madison/core/madison/repositories/chat-routines.repository';
import { listExpiredDeletedChatIds, purgeChatSession } from '@madison/core/madison/repositories/chat.repository';
import type { ChatAnswer, SavedHomes, WorkspaceChatRpc } from '@madison/core/madison/workspace-chat-rpc';
import type { RunLogger } from '../run-scheduled';

/** The hour (UTC) of the cron run that purges what people deleted more than 30 days ago. */
export const PURGE_HOUR = 4;
/** Past the 30 days, so that no restore of the chat still runs. */
const SETTLED_MS = 60 * 60_000;
/** Chats of one workspace in one run; the rest goes on the next day. */
const CHATS_PER_WORKSPACE = 50;
/** The most chats of one workspace that a run tries: those that fail are passed over, so the ones after them still go. */
const CHATS_TRIED = 500;
/** The most chats of a workspace that the count without a delete looks at. */
const CHATS_COUNTED = 1000;
/** Nothing new starts after this time: the cron call has other work, and may take 15 minutes in all. */
const BUDGET_MS = 4 * 60_000;
const CALL_MS = 30_000;
const DAY_MS = 24 * 60 * 60_000;

/** The var PURGE_DELETED_CHATS: only exactly `on` deletes. With anything else the run only counts. */
export const purgesDeletedChats = (value: string | undefined): boolean => value === 'on';
/** The var PURGE_PAST_FAILED_CHATS, the same way: after chats that failed, the ones that come next go too. Else they are only counted. */
export const purgesPastFailedChats = (value: string | undefined): boolean => value === 'on';

/** The object of a workspace gave no answer in time. */
export class NoAnswerError extends Error {
  override readonly name = 'NoAnswerError';
}

export interface PurgePorts {
  /** The database's clock. */
  now(): Promise<Date>;
  /** Every workspace that is not being deleted: also a suspended one. */
  listIds(): Promise<string[]>;
  /** The chats that a person deleted before `olderThan` and nobody restored, oldest first, without those of `skip`. */
  expiredChats(workspaceId: string, olderThan: Date, limit: number, skip?: string[]): Promise<string[]>;
  /** The chat's text, images and saved session in the workspace's object: as "Delete forever" does it. */
  purgeChat(workspaceId: string, chatId: string): Promise<ChatAnswer>;
  /** Its rows, only if it is still deleted. False: it was restored. */
  purgeRows(workspaceId: string, chatId: string, olderThan: Date): Promise<boolean>;
  countRoutines(workspaceId: string, olderThan: Date): Promise<number>;
  purgeRoutines(workspaceId: string, olderThan: Date): Promise<number>;
  /** How much the saved sessions take; null for a workspace with none. */
  savedHomes(workspaceId: string): Promise<SavedHomes | null>;
  /** Asks the object to delete the sessions that all chats shared before: its own switch decides, and is off by default. Null: there are none. */
  deleteOldHomes(workspaceId: string): Promise<{ on: boolean; deleted: number; done: boolean } | null>;
  logger: Pick<RunLogger, 'info' | 'warn'>;
}

export interface PurgeCounts {
  chats: number;
  routines: number;
  kept: number;
  failed: number;
  /** Workspaces that the time did not reach. */
  left: number;
}

/** Also the workspace object's own words for it: over RPC an error keeps its message, not its class. */
const goneMeanwhile = (error: unknown): boolean =>
  isWorkspaceDeleted(error) || (error instanceof Error && error.message === new WorkspaceDeletedError().message);
const kindOf = (error: unknown): string => (error instanceof Error ? error.name : 'unknown');
const megabytes = (bytes: number): number => Math.round(bytes / 1024 / 102.4) / 10;
/**
 * In an order that is new each day, so that those that take all the time (an object that does not answer) are not before the same others
 * day after day.
 */
export function shuffled(ids: string[], day: number): string[] {
  const place = (id: string) => createHash('sha256').update(`${day} ${id}`).digest('hex');
  return ids
    .map((id) => ({ id, at: place(id) }))
    .sort((a, b) => (a.at < b.at ? -1 : 1))
    .map(({ id }) => id);
}

/**
 * The daily purge of the cloud, as a self-hosted Madison has it (core's chat/purge-chats.ts): each chat and routine that a person deleted
 * more than 30 days ago goes for good. The object comes first and the rows last, so what fails is found again the next day. Without
 * `deletes` it only counts them. Then one log line for each workspace says how much its saved sessions take. The log has ids and counts
 * only. It never throws: the cron has other work. `pastFailed`: the chats after those that failed go in the same run, else the log says
 * how many they are.
 */
export async function purgeDeleted(
  ports: PurgePorts,
  deletes: boolean,
  clock: () => number = Date.now,
  pastFailed = false,
): Promise<PurgeCounts> {
  const total: PurgeCounts = { chats: 0, routines: 0, kept: 0, failed: 0, left: 0 };
  const until = clock() + BUDGET_MS;
  const failed = (what: string, error: unknown, workspaceId?: string) => {
    // It began to be deleted meanwhile: all of it goes.
    if (goneMeanwhile(error)) return;
    total.failed++;
    ports.logger.warn(`${what}; the next daily run tries again`, { ...(workspaceId ? { workspaceId } : {}), error: kindOf(error) });
  };
  let now: Date;
  let ids: string[];
  try {
    now = await ports.now();
    ids = await ports.listIds();
  } catch (error) {
    failed('The purge of deleted chats did not start', error);
    return total;
  }
  const day = Math.floor(now.getTime() / DAY_MS);
  const olderThan = new Date(restorableSince(now).getTime() - SETTLED_MS);
  const silent = new Set<string>();
  /** All that wait after the first chats of a run. These go without the second switch too, as long as not all of the first ones fail. */
  const countAfter = async (workspaceId: string, first: string[], failedNow: number) => {
    try {
      const chats = (await ports.expiredChats(workspaceId, olderThan, CHATS_COUNTED, first)).length;
      if (chats > 0)
        ports.logger.info('Deleted chats wait after ones that failed', {
          workspaceId,
          chats,
          more: chats === CHATS_COUNTED,
          failed: failedNow,
          of: first.length,
        });
    } catch (error) {
      if (!goneMeanwhile(error))
        ports.logger.warn('The deleted chats that wait were not counted, and none of them was deleted', {
          workspaceId,
          error: kindOf(error),
        });
    }
  };
  const workspaces = shuffled(ids, day);
  for (const workspaceId of workspaces) {
    if (clock() >= until) {
      total.left++;
      continue;
    }
    try {
      if (!deletes) {
        const chats = (await ports.expiredChats(workspaceId, olderThan, CHATS_COUNTED)).length;
        const routines = await ports.countRoutines(workspaceId, olderThan);
        total.chats += chats;
        total.routines += routines;
        if (chats + routines > 0) ports.logger.info('Would purge deleted chats and routines', { workspaceId, chats, routines });
        continue;
      }
      total.routines += await ports.purgeRoutines(workspaceId, olderThan);
      const tried: string[] = [];
      let first: string[] = [];
      let open = CHATS_PER_WORKSPACE;
      let goesOn = true;
      while (goesOn && open > 0 && tried.length < CHATS_TRIED && (pastFailed || tried.length === 0)) {
        const limit = Math.min(open, CHATS_TRIED - tried.length);
        const batch = await ports.expiredChats(workspaceId, olderThan, limit, tried);
        if (batch.length === 0) break;
        if (tried.length === 0) first = batch;
        for (const chatId of shuffled(batch, day)) {
          if (clock() >= until) {
            goesOn = false;
            break;
          }
          tried.push(chatId);
          try {
            const answer = await ports.purgeChat(workspaceId, chatId);
            if (!answer.ok) throw new Error(answer.message);
            if (await ports.purgeRows(workspaceId, chatId, olderThan)) total.chats++;
            else total.kept++;
            open--;
          } catch (error) {
            failed('A deleted chat was not purged', error, workspaceId);
            if (!goneMeanwhile(error) && !(error instanceof NoAnswerError)) continue;
            // Its other chats would each wait as long.
            if (error instanceof NoAnswerError) silent.add(workspaceId);
            goesOn = false;
            break;
          }
        }
        // These were the last ones.
        if (batch.length < limit) break;
      }
      const went = CHATS_PER_WORKSPACE - open;
      if (!pastFailed && first.length === CHATS_PER_WORKSPACE && went < tried.length && clock() < until)
        await countAfter(workspaceId, first, tried.length - went);
      if (pastFailed && open > 0 && tried.length >= CHATS_TRIED)
        ports.logger.warn('The purge tried its most chats of a workspace, and did not look at the ones after them', { workspaceId });
    } catch (error) {
      failed('The deleted chats and routines of a workspace were not read', error, workspaceId);
    }
  }
  ports.logger.info(deletes ? 'Deleted chats and routines purged' : 'Deleted chats and routines counted, none purged', { ...total });
  // After all purges, in the time that is left.
  for (const workspaceId of workspaces) {
    if (clock() >= until) break;
    if (silent.has(workspaceId)) continue;
    try {
      const homes = await ports.savedHomes(workspaceId);
      if (homes)
        ports.logger.info('Saved chat sessions', {
          workspaceId,
          copies: homes.all.copies,
          mb: megabytes(homes.all.bytes),
          toRemove: homes.toRemove.copies,
          unrecorded: homes.unrecorded.copies,
          unrecordedMb: megabytes(homes.unrecorded.bytes),
        });
      const old = await ports.deleteOldHomes(workspaceId);
      if (old?.on) ports.logger.info('Old shared chat sessions deleted', { workspaceId, files: old.deleted, done: old.done });
    } catch (error) {
      if (!goneMeanwhile(error))
        ports.logger.warn('The saved chat sessions of a workspace were not counted, or its old shared ones not deleted', {
          workspaceId,
          error: kindOf(error),
        });
    }
  }
  return total;
}

/** The answer of the object or the storage, or an error after `CALL_MS`. */
export async function inTime<T>(call: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new NoAnswerError('no answer in time')), CALL_MS);
  });
  try {
    return await Promise.race([call, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The rows on core's pool, each statement in its workspace; the rest in the workspace's object. */
export function poolPurge(
  settings: Record<string, string | undefined>,
  bucket: Pick<R2BucketLike, 'list'>,
  objectOf: (workspaceId: string) => Pick<WorkspaceChatRpc, 'purgeChat' | 'savedHomes' | 'deleteOldHomes'>,
  logger: Pick<RunLogger, 'info' | 'warn'>,
): PurgePorts {
  // Without a file there, the object is not woken.
  const hasFiles = async (prefix: string) => (await inTime(bucket.list({ prefix, limit: 1 }))).objects.length > 0;
  return {
    async now() {
      const { rows } = await getDb().execute(sql`select extract(epoch from now())::float8 as now`);
      const seconds = Number(rows[0]?.now);
      if (!(seconds > 0)) throw new Error('the database gave no time');
      return new Date(seconds * 1000);
    },
    async listIds() {
      const rows = await getDb()
        .select({ id: madisonWorkspaces.id })
        .from(madisonWorkspaces)
        .where(ne(madisonWorkspaces.status, 'deleting'))
        .orderBy(madisonWorkspaces.id);
      return rows.map((row) => row.id);
    },
    expiredChats: (workspaceId, olderThan, limit, skip) =>
      withWorkspace(workspaceId, (db) => listExpiredDeletedChatIds(db, { workspaceId, olderThan, limit, skip }), settings),
    purgeChat: (workspaceId, chatId) => inTime(objectOf(workspaceId).purgeChat(workspaceId, chatId)),
    purgeRows: (workspaceId, sessionId, expiredBefore) =>
      withWorkspace(workspaceId, (db) => purgeChatSession(db, { workspaceId, sessionId, expiredBefore }), settings),
    countRoutines: (workspaceId, olderThan) =>
      withWorkspace(workspaceId, (db) => countExpiredChatRoutines(db, { workspaceId, olderThan }), settings),
    purgeRoutines: (workspaceId, olderThan) =>
      withWorkspace(workspaceId, (db) => purgeExpiredChatRoutines(db, { workspaceId, olderThan }), settings),
    savedHomes: async (workspaceId) =>
      (await hasFiles(`ws/${workspaceId}/chat-homes/`)) ? inTime(objectOf(workspaceId).savedHomes(workspaceId)) : null,
    deleteOldHomes: async (workspaceId) =>
      (await hasFiles(`ws/${workspaceId}/sessions/`)) ? inTime(objectOf(workspaceId).deleteOldHomes(workspaceId)) : null,
    logger,
  };
}
