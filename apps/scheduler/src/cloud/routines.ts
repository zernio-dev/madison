import { isWorkspaceDeleted } from '@madison/core/db/workspace-deleted';
import type { ChatAnswer, WorkspaceChatRpc } from '@madison/core/madison/workspace-chat-rpc';
import { hasRight } from '@madison/core/madison/members/levels';
import { roleOfEmail } from '@madison/core/madison/members/members';
import { isHeldToWorkspaceModel } from '@madison/core/madison/members/workspace-model';
import { type DueChatRoutineCursor, hasDueChatRoutine } from '@madison/core/madison/repositories/chat-routines.repository';
import type { CloudProvider } from '@madison/core/madison/setup/cloud-keys-contract';
import type { ModelState } from '@madison/core/madison/setup/model-state';
import { ROUTINE_WAITS } from '@madison/core/madison/stored-errors';
import type { MadisonDb } from '@madison/core/madison/types';
import { errorForLog } from '@madison/errors';
import { type RoutineAgent, runDueRoutines } from '../run-routines';
import type { RunLogger } from '../run-scheduled';

/** What a routine needs of the workspace's object: what its chat does now, and the send that every chat of the cloud uses. */
export type RoutineObject = Pick<WorkspaceChatRpc, 'brainRun' | 'chatRuntime' | 'sendMessage'>;

const MINUTE_MS = 60_000;
/** The object answers a send at once (the turn runs on after it); without an answer the routine says that it is not known. */
const CALL_MS = 20_000;
/** No new run starts in a turn of a workspace after this time: the other workspaces come first. */
const TURN_MS = 10_000;
/** A workspace gets no new turn after so much time in its turns: its other routines wait for the next minute. */
const WORKSPACE_MS = 40_000;
/** No new workspace starts after this time: a cron call of a Worker may take 15 minutes. */
const CRON_MS = 10 * MINUTE_MS;
/** So many workspaces at the same time, so that a slow one does not hold back the others. */
const AT_ONCE = 5;
/** A follow-up that could not run for a day is not tried again by itself. */
const GIVE_UP_MS = 24 * 60 * MINUTE_MS;
/** A run that is an hour late (Madison was down, or her cloud did not run routines yet) does not start by itself. */
const LATE_MS = 60 * MINUTE_MS;

/**
 * Runs a workspace's routines in its own object, with its caps and its keys, as a message of the person who made the routine.
 * The object keeps no chat before its first message, so `open` has nothing to do. After a call without an answer no more runs start.
 */
export function objectRoutines({
  object,
  workspaceId,
  makerNow,
  isHeld,
  modelOf,
  clock = Date.now,
}: {
  object: RoutineObject;
  workspaceId: string;
  makerNow: NonNullable<RoutineAgent['makerNow']>;
  /** Whether the owner holds this person to the workspace's model. */
  isHeld: (userEmail: string) => Promise<boolean>;
  /** The model of this provider, or of the one that the workspace chose for new chats. */
  modelOf: (provider?: CloudProvider) => Promise<ModelState>;
  clock?: () => number;
}): RoutineAgent & { silent(): boolean } {
  const until = clock() + TURN_MS;
  let silent = false;
  const inTime = async <T>(call: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        silent = true;
        reject(new Error(`the workspace object did not answer in ${CALL_MS / 1000} s`));
      }, CALL_MS);
    });
    try {
      return await Promise.race([call, late]);
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    ready: async () => true,
    // A chat keeps the provider that it started with.
    hasNoModel: async (chat) => {
      const chatId = await chat();
      const provider = chatId ? (await inTime(object.chatRuntime(workspaceId, chatId))).runtime : null;
      return (await modelOf(provider ?? undefined)) === 'none';
    },
    mayGoOn: () => !silent && clock() < until,
    silent: () => silent,
    makerNow,
    lateAfterMs: LATE_MS,
    giveUpAfterMs: GIVE_UP_MS,
    retryFirstMs: 5 * MINUTE_MS,
    statusOf: async (chat) => {
      const answer = await inTime(object.brainRun(workspaceId, chat.id));
      if (!answer.ok) throw new Error(`the workspace object answered ${answer.status}`);
      // The object says `queued` for a chat that it does not know: one without a first message, so nothing runs in it.
      return answer.status === 'queued' ? chat.status : answer.status;
    },
    open: async () => undefined,
    send: async (message) => {
      const held = (await isHeld(message.userEmail)) ? { onWorkspaceModel: true } : {};
      const answer: ChatAnswer<{ seq: number }> = await inTime(object.sendMessage(workspaceId, { ...message, ...held }));
      if (answer.ok) return null;
      if (answer.status === 409) return { wait: ROUTINE_WAITS.busy, retryMs: 5 * MINUTE_MS };
      if (answer.status === 429) return { wait: ROUTINE_WAITS.limit, retryMs: 60 * MINUTE_MS };
      // Just after a restart of the object: nothing was sent.
      if (answer.status === 503) return { wait: ROUTINE_WAITS.restarting, retryMs: 5 * MINUTE_MS };
      throw new Error(`the workspace object refused the message (${answer.status})`);
    },
  };
}

/** Where a workspace is in this call of the cron: `after` its last run, with `usedMs` of its time gone. */
type Turn = { workspaceId: string; after?: DueChatRoutineCursor; usedMs: number };

/**
 * The first turn of each workspace. Each minute begins at another place of the list, so that after a call with no time for all of them it is
 * not always the same ones that wait.
 */
function firstTurns(workspaceIds: string[], now: Date): Turn[] {
  const minute = Math.floor(now.getTime() / MINUTE_MS);
  // The golden ratio spreads the places of minutes that follow each other over the whole list.
  const start = Math.floor(((minute * 0.618_033_988_75) % 1) * workspaceIds.length);
  return [...workspaceIds.slice(start), ...workspaceIds.slice(0, start)].map((workspaceId) => ({ workspaceId, usedMs: 0 }));
}

/**
 * The jobs that people asked for, and the due routines, of every active workspace, each with the database of its own workspace, some workspaces at the same time.
 * The workspaces take turns: one that has more due routines than a turn runs goes to the end of the line.
 * One that fails is logged and does not hold back the others; the call then throws, so that the cron's run shows it.
 */
export async function runCloudRoutines({
  workspaceIds,
  withDb,
  inWorkspace,
  objectOf,
  modelOf,
  startJobs,
  now,
  logger,
  clock = Date.now,
}: {
  workspaceIds: () => Promise<string[]>;
  withDb: (workspaceId: string, run: (db: MadisonDb) => Promise<void>) => Promise<void>;
  /** Runs in the workspace's context: the message of a run names the ad accounts of its settings. */
  inWorkspace: (workspaceId: string, run: () => Promise<void>) => Promise<void>;
  objectOf: (workspaceId: string) => RoutineObject;
  modelOf: (db: MadisonDb, workspaceId: string, provider?: CloudProvider) => Promise<ModelState>;
  /** The jobs that people of the workspace asked for (asked-jobs.ts). */
  startJobs: (db: MadisonDb, workspaceId: string) => Promise<void>;
  now: Date;
  logger: RunLogger;
  clock?: () => number;
}): Promise<void> {
  const until = clock() + CRON_MS;
  const failed: string[] = [];
  const left = firstTurns(await workspaceIds(), now);
  const worker = async () => {
    while (left.length > 0 && clock() < until) {
      const turn = left.shift()!;
      const { workspaceId, after } = turn;
      const began = clock();
      try {
        await withDb(workspaceId, async (db) => {
          if (!after) {
            // A job that does not start holds back no routine.
            await startJobs(db, workspaceId).catch((error: unknown) => {
              if (isWorkspaceDeleted(error)) throw error;
              logger.error('Asked jobs failed', { workspaceId, error: errorForLog(error) });
              failed.push(workspaceId);
            });
            // Most workspaces have nothing due in a minute: no more reads for them.
            if (!(await hasDueChatRoutine(db, { workspaceId, now }))) return;
          }
          const makerNow = async (userEmail: string) => {
            const role = await roleOfEmail(db, workspaceId, userEmail);
            return role === null ? 'gone' : hasRight(role, 'chat') ? 'may-chat' : 'views';
          };
          const agent = objectRoutines({
            object: objectOf(workspaceId),
            workspaceId,
            makerNow,
            isHeld: (email) => isHeldToWorkspaceModel(db, workspaceId, { email }),
            modelOf: (provider) => modelOf(db, workspaceId, provider),
            clock,
          });
          await inWorkspace(workspaceId, async () => {
            const next = await runDueRoutines({ db, agent, workspaceId, now, logger, after, onePage: true });
            const usedMs = turn.usedMs + clock() - began;
            if (next && !agent.silent() && usedMs < WORKSPACE_MS) left.push({ workspaceId, after: next, usedMs });
          });
        });
      } catch (error) {
        // Deleted after the list was read: it has no routines any more.
        if (isWorkspaceDeleted(error)) continue;
        logger.error('Routines failed', { workspaceId, error: errorForLog(error) });
        failed.push(workspaceId);
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  if (left.length > 0) logger.warn('Routines: no time for every workspace, the next minute goes on', { left: left.length });
  if (failed.length > 0)
    throw new Error(`The routines or jobs of ${new Set(failed).size} workspace(s) failed: ${[...new Set(failed)].join(', ')}`);
}
