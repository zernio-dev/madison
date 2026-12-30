import type { MadisonChatRoutineRow } from '@madison/core/db/schema/madison-chat-routines';
import { agentFetch, agentMessageRequest, agentSessionRequest, type AgentEndpoint } from '@madison/core/madison/agent-transport';
import { type EmailRule, onAllowList } from '@madison/core/madison/allowed-emails';
import { buildRoutineMessage, nextRunAt } from '@madison/core/madison/chat/routine-message';
import { routineMessageId } from '@madison/core/madison/chat/routine-message-id';
import { companyConfig } from '@madison/core/madison/company-config';
import { isOwnerId } from '@madison/core/madison/owner-identity';
import {
  claimChatRoutine,
  findChatRoutine,
  type DueChatRoutine,
  type DueChatRoutineCursor,
  listDueChatRoutines,
  updateChatRoutine,
  type ChatRoutineRunState,
} from '@madison/core/madison/repositories/chat-routines.repository';
import { restorableSince } from '@madison/core/madison/config';
import { readCompanySite } from '@madison/core/madison/repositories/company-site.repository';
import { deleteChatSession, findChatSession, insertChatSession } from '@madison/core/madison/repositories/chat.repository';
import { type ModelState, readModelState } from '@madison/core/madison/setup/model-state';
import { ROUTINE_WAITS, storedRoutineError } from '@madison/core/madison/stored-errors';
import type { MadisonDb } from '@madison/core/madison/types';
import { errorForLog } from '@madison/errors';
import type { SourceLogger } from './sources';

const REQUEST_TIMEOUT_MS = 20_000;
const MESSAGE_TIMEOUT_MS = 60_000;
const RETRY_MS = 60 * 60 * 1000;
/** The words of ROUTINE_WAITS.restarting say it. */
const STARTING_RETRY_MS = 5 * 60 * 1000;
/** So many due routines are read at a time. */
const PAGE = 10;
/** A new chat waiting on a question does not hold the next run back; a thread waiting on one does, since the run would post into it. */
const BUSY_NEW = ['queued', 'running'];
const BUSY_THREAD = ['queued', 'running', 'waiting'];

type Session = NonNullable<Awaited<ReturnType<typeof findChatSession>>>;

/** Who runs a routine's chats: madison-agentd on a self-hosted Madison, the workspace's own object in the cloud. */
export interface RoutineAgent {
  /** False while no run can start at all: every due routine stays due. `due` is how many wait, at most a page of them. */
  ready(due: number): Promise<boolean>;
  /**
   * Whether Madison has no model for a run, which is no fault: the routine stays due, is not claimed, and says so. `chat` reads the chat
   * that the run would post into, null for a new one. Absent, or when it fails: the run goes on.
   */
  hasNoModel?(chat: () => Promise<string | null>): Promise<boolean>;
  /** What the chat does now: `status` is what the database says, which only madison-agentd keeps up to date. */
  statusOf(chat: { id: string; status: string }): Promise<string>;
  /** Tells the agent of a new chat, before its first message. */
  open(chat: { id: string; userEmail: string }): Promise<void>;
  /** Sends the run's message. `wait`: nothing was sent, and why; the run is tried again after `retryMs`. */
  send(message: { chatId: string; messageId: string; text: string; userEmail: string }): Promise<{ wait: string; retryMs: number } | null>;
  /** False when no more runs may start now: the next cron takes the routines that are left. Asked before each one. */
  mayGoOn?(): boolean;
  /** Whether the person who made the routine may still ask Madison: `views` is a person of the workspace who may only read it. Absent: always. */
  makerNow?(userEmail: string): Promise<'may-chat' | 'views' | 'gone'>;
  /** A run that is later than this does not start by itself: a person decides. Absent: every late run starts. */
  lateAfterMs?: number;
  /** A one-off that did not run in this time after its own time is not tried again: a person decides. Absent: it is tried each hour. */
  giveUpAfterMs?: number;
  /** How soon a run that could not start is tried again, the first time; after that each hour. Absent: a repeating routine waits for its next time. */
  retryFirstMs?: number;
}

/** The runtime of the chat still starts: the agent service stored nothing. Not its `busy`, which can come after a message is stored. */
class AgentStarting extends Error {}

async function callAgent({
  agent,
  request,
  timeoutMs,
}: {
  agent: AgentEndpoint;
  request: ReturnType<typeof agentSessionRequest>;
  timeoutMs: number;
}): Promise<void> {
  const response = await agentFetch(agent, { ...request, signal: AbortSignal.timeout(timeoutMs) });
  if (response.status === 503) {
    const said = (await response.json().catch(() => null)) as { error?: { code?: unknown } } | null;
    if (said?.error?.code === 'starting') throw new AgentStarting(`madison-agentd still starts the model for ${request.path}`);
  }
  if (!response.ok) throw new Error(`madison-agentd answered ${request.path} with HTTP ${response.status}`);
}

/**
 * Whether the routines of a person still run on a self-hosted Madison. With `allowedEmails`, the person must be on the list or be the one
 * local owner. Without the list there is only that owner, so every routine is theirs.
 */
const mayRunRoutines: EmailRule = (email) => {
  const { allowedEmails } = companyConfig();
  return !allowedEmails || isOwnerId(email) || onAllowList(allowedEmails)(email);
};

/** The port of a self-hosted Madison. While the agent service has no login of its model, no run can start. */
export function agentdRoutines({
  db,
  agent,
  workspaceId,
  logger,
}: {
  db: MadisonDb;
  agent: AgentEndpoint;
  workspaceId: string;
  logger: SourceLogger;
}): RoutineAgent {
  let model: ModelState = 'unknown';
  return {
    makerNow: async (userEmail) => ((await mayRunRoutines(userEmail)) ? 'may-chat' : 'gone'),
    ready: async (due) => {
      model = await readModelState(db, workspaceId, { agent });
      if (model !== 'lost') return true;
      logger.warn(
        'Routines wait: the agent service needs its login: Claude, or Codex with MADISON_PROVIDER=codex (docs/user/claude-login.md)',
        {
          workspaceId,
          due,
        },
      );
      return false;
    },
    hasNoModel: async () => model === 'none',
    statusOf: async (chat) => chat.status,
    open: ({ id, userEmail }) =>
      callAgent({
        agent,
        request: agentSessionRequest({
          id,
          userEmail,
          permissionMode: 'default',
          ...(agent.callbackApp ? { app: agent.callbackApp } : {}),
        }),
        timeoutMs: REQUEST_TIMEOUT_MS,
      }),
    send: async ({ chatId, messageId, text, userEmail }) => {
      try {
        await callAgent({
          agent,
          request: agentMessageRequest({ sessionId: chatId, messageId, text, images: [], userEmail }),
          timeoutMs: MESSAGE_TIMEOUT_MS,
        });
        return null;
      } catch (error) {
        if (!(error instanceof AgentStarting)) throw error;
        return { wait: ROUTINE_WAITS.restarting, retryMs: STARTING_RETRY_MS };
      }
    },
  };
}

/** The row exists before madison-agentd hears of the session, as in the app; a session agentd refuses is deleted again. */
async function openSession({
  db,
  agent,
  routine,
  now,
}: {
  db: MadisonDb;
  agent: RoutineAgent;
  routine: MadisonChatRoutineRow;
  now: Date;
}): Promise<Session> {
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: routine.schedule?.timeZone ?? 'UTC', day: 'numeric', month: 'short' }).format(
    now,
  );
  const session = await insertChatSession(db, {
    workspaceId: routine.workspaceId,
    userEmail: routine.userEmail,
    permissionMode: 'default',
    model: null,
    title: `${routine.name} · ${day}`,
    routineId: routine.id,
  });
  try {
    await agent.open({ id: session.id, userEmail: routine.userEmail });
  } catch (error) {
    await deleteChatSession(db, { workspaceId: routine.workspaceId, sessionId: session.id });
    throw error;
  }
  return session;
}

/** The chat that a routine writes in, or the one of its last run: the row, which can be in Deleted. */
async function watchedChat({
  db,
  routine,
}: {
  db: MadisonDb;
  routine: MadisonChatRoutineRow;
}): Promise<{ inThread: boolean; found: Session | null }> {
  const inThread = routine.kind === 'followup' || routine.thread === 'same';
  const watched = inThread ? routine.threadSessionId : routine.lastSessionId;
  const stored = watched ? await findChatSession(db, { workspaceId: routine.workspaceId, sessionId: watched, includeDeleted: true }) : null;
  // Each person's routine writes in a chat of theirs: after another person changed what it does, its next run opens a new one.
  const found = routine.kind === 'routine' && inThread && stored && !samePerson(stored.userEmail, routine.userEmail) ? null : stored;
  return { inThread, found };
}

/** The chat that exists and takes the next run of a due routine, null when the run opens a new one. */
async function nextChatOf({
  db,
  workspaceId,
  routineId,
}: {
  db: MadisonDb;
  workspaceId: string;
  routineId: string;
}): Promise<string | null> {
  const routine = await findChatRoutine(db, { workspaceId, routineId });
  if (!routine) return null;
  const { inThread, found } = await watchedChat({ db, routine });
  return inThread && found && !found.deletedAt && found.status !== 'closed' ? found.id : null;
}

/**
 * The chat the run posts into, or why it cannot run now. A same-thread routine whose chat is gone starts a new one. A
 * chat staff can still restore from Deleted is not gone: the run waits for the restore and is tried again in an hour (a follow-up: until
 * `giveUpAfterMs`).
 */
async function targetOf({
  db,
  agent,
  routine,
  now,
}: {
  db: MadisonDb;
  agent: RoutineAgent;
  routine: MadisonChatRoutineRow;
  now: Date;
}): Promise<{ thread: Session | null } | { skip: string; disable?: boolean }> {
  const { inThread, found } = await watchedChat({ db, routine });
  if (inThread && found?.deletedAt && found.deletedAt >= restorableSince(now)) return { skip: ROUTINE_WAITS.threadInDeleted };
  const session = found?.deletedAt ? null : found;
  if (session && (inThread ? BUSY_THREAD : BUSY_NEW).includes(await agent.statusOf(session))) return { skip: ROUTINE_WAITS.stillRunning };
  if (!inThread) return { thread: null };
  if (session && session.status !== 'closed') return { thread: session };
  return routine.kind === 'followup' ? { skip: ROUTINE_WAITS.threadGone, disable: true } : { thread: null };
}

const samePerson = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const isOneOff = (routine: Pick<MadisonChatRoutineRow, 'schedule'>) => routine.schedule !== null && 'at' in routine.schedule;

/** The next time of the routine, or in an hour: also for a schedule that cannot be read, so that its routine does not hold back the others. */
function leaseOf({ due, now, log }: { due: DueChatRoutine; now: Date; log: (line: string) => void }): Date {
  let next: Date | null = null;
  try {
    next = due.schedule && nextRunAt(due.schedule, now);
  } catch (error) {
    log(`routine ${due.id}: its schedule cannot be read: ${errorForLog(error)}`);
  }
  return next ?? new Date(now.getTime() + RETRY_MS);
}

/** Whether the run comes too late to start by itself: its time was long ago, or a one-off was tried again and again since then. */
function isTooLate({ agent, due, now }: { agent: RoutineAgent; due: DueChatRoutine & { nextRunAt: Date }; now: Date }): boolean {
  const { lateAfterMs = Infinity, giveUpAfterMs = Infinity } = agent;
  const since = due.schedule && 'at' in due.schedule ? now.getTime() - Date.parse(due.schedule.at) : 0;
  return now.getTime() - due.nextRunAt.getTime() > lateAfterMs || since > giveUpAfterMs;
}

async function runClaimed({
  db,
  agent,
  routine,
  now,
  log,
}: {
  db: MadisonDb;
  agent: RoutineAgent;
  routine: MadisonChatRoutineRow;
  now: Date;
  log: (line: string) => void;
}): Promise<ChatRoutineRunState> {
  const maker = (await agent.makerNow?.(routine.userEmail)) ?? 'may-chat';
  if (maker !== 'may-chat') {
    const [once, again] =
      maker === 'views' ? [ROUTINE_WAITS.makerViewsOnce, ROUTINE_WAITS.makerViews] : [ROUTINE_WAITS.makerGone, ROUTINE_WAITS.makerLeft];
    return { lastError: routine.kind === 'followup' ? once : again, enabled: false, nextRunAt: null };
  }
  const target = await targetOf({ db, agent, routine, now });
  if ('skip' in target)
    return target.disable
      ? { lastError: target.skip, enabled: false, nextRunAt: null }
      : { lastError: target.skip, nextRunAt: new Date(now.getTime() + RETRY_MS) };
  const check = routine.runCount + 1;
  // The run may open the company's own website. Without it the run goes on, and opens only the sites that its text names.
  const website = await readCompanySite(db, { workspaceId: routine.workspaceId }).catch((error: unknown) => {
    log(`routine ${routine.id}: the company website is not read: ${error instanceof Error ? error.name : 'unknown'}`);
    return null;
  });
  const text = buildRoutineMessage({ routine, now, unattended: true, check: target.thread ? check : undefined, website });
  // Staff may have deleted or paused the routine since the claim (a restore brings it back paused): read it again just
  // before anything reaches madison-agentd. The write after the run skips a deleted routine.
  const current = await findChatRoutine(db, { workspaceId: routine.workspaceId, routineId: routine.id });
  if (!current?.enabled) return { lastError: ROUTINE_WAITS.stopped };
  const session = target.thread ?? (await openSession({ db, agent, routine, now }));
  const bound = {
    lastSessionId: session.id,
    ...(routine.kind === 'routine' && routine.thread === 'same' ? { threadSessionId: session.id } : {}),
  };
  let held: { wait: string; retryMs: number } | null;
  try {
    held = await agent.send({ chatId: session.id, messageId: routineMessageId(routine), text, userEmail: routine.userEmail });
  } catch (error) {
    // The agent holds the session by now, and a timed-out send may still have started the turn, so the chat stays.
    return {
      ...bound,
      lastError: storedRoutineError({ where: `routine ${routine.id}`, error, log, run: isOneOff(routine) ? 'sent-once' : 'sent' }),
    };
  }
  if (held) {
    // Nothing was sent: a chat opened for this run would stay empty in the list.
    if (!target.thread) await deleteChatSession(db, { workspaceId: routine.workspaceId, sessionId: session.id });
    return { lastError: held.wait, nextRunAt: new Date(now.getTime() + held.retryMs) };
  }
  return { ...bound, lastRunAt: now, lastError: null, runCount: check, ...(isOneOff(routine) ? { enabled: false, nextRunAt: null } : {}) };
}

/**
 * Writes how the run went. Its next run only when nobody changed the routine meanwhile: a person's new schedule, or a pause, stays. What went
 * wrong is not written on a routine that another person took over meanwhile: it was about the run of the person before.
 */
async function settle({
  db,
  routine: { workspaceId, id: routineId, userEmail },
  lease,
  state: { nextRunAt, enabled, ...rest },
}: {
  db: MadisonDb;
  routine: MadisonChatRoutineRow;
  lease: Date;
  state: ChatRoutineRunState;
}): Promise<void> {
  if (nextRunAt !== undefined) {
    const change = { ...rest, ...(enabled === undefined ? {} : { enabled }) };
    if (await claimChatRoutine(db, { workspaceId, routineId, dueAt: lease, nextRunAt, userEmail, change })) return;
  }
  if (await updateChatRoutine(db, { workspaceId, routineId, userEmail, change: rest })) return;
  const { lastError: _about, ...ran } = rest;
  if (Object.keys(ran).length > 0) await updateChatRoutine(db, { workspaceId, routineId, change: ran });
}

/**
 * Runs every routine whose next run is due. Each is claimed first by moving its next run on, so overlapping crons run it
 * once; a one-off is claimed for an hour, so a run that dies before it is recorded comes round again. A run held back by
 * its previous run or its thread still working, or one madison-agentd refuses, is retried in an hour if it is a one-off,
 * and waits for its next slot otherwise; a busy recurring one is retried in an hour too. While the agent can start no run
 * (a self-hosted agent service with no login, or no model for the chat) nothing is claimed: every due routine stays due and runs after
 * the sign-in, in the cloud only when it is not later than `lateAfterMs`.
 * With `lateAfterMs`, a run that is later than that is left out: a one-off is turned off and says so, a repeating one goes on
 * from its next time.
 *
 * The due routines are read in pages, without their text. With `onePage`, only one page runs. The answer is where to go on after the runs of
 * this call (`after` of the next one), or null when no due routine is left.
 */
export async function runDueRoutines({
  db,
  agent,
  workspaceId,
  now,
  logger,
  after,
  onePage = false,
}: {
  db: MadisonDb;
  agent: RoutineAgent;
  workspaceId: string;
  now: Date;
  logger: SourceLogger;
  after?: DueChatRoutineCursor;
  onePage?: boolean;
}): Promise<DueChatRoutineCursor | null> {
  let last = after;
  for (let first = true; ; first = false) {
    const page = await listDueChatRoutines(db, { workspaceId, now, after: last, limit: PAGE });
    if (first && page.length > 0 && !(await agent.ready(page.length))) return null;
    for (const due of page) {
      if (agent.mayGoOn && !agent.mayGoOn()) return last ?? null;
      if (!due.nextRunAt) continue;
      const one = { ...due, nextRunAt: due.nextRunAt };
      await runDue({ db, agent, workspaceId, due: one, now, logger });
      last = { id: one.id, nextRunAt: one.nextRunAt };
    }
    if (page.length < PAGE) return null;
    if (onePage) return last ?? null;
  }
}

/** Claims one due routine and runs it, or leaves it out when it is too late. */
async function runDue({
  db,
  agent,
  workspaceId,
  due,
  now,
  logger,
}: {
  db: MadisonDb;
  agent: RoutineAgent;
  workspaceId: string;
  due: DueChatRoutine & { nextRunAt: Date };
  now: Date;
  logger: SourceLogger;
}): Promise<void> {
  const log = (line: string) => logger.warn(line);
  const chat = () => nextChatOf({ db, workspaceId, routineId: due.id });
  const noModel = await agent.hasNoModel?.(chat).catch((error: unknown) => {
    log(`routine ${due.id}: not known whether its model is there: ${errorForLog(error)}`);
    return null;
  });
  if (noModel) {
    // Once: a routine that is due is looked at each minute.
    if (due.lastError !== ROUTINE_WAITS.noModel) {
      await updateChatRoutine(db, { workspaceId, routineId: due.id, change: { lastError: ROUTINE_WAITS.noModel } });
      logger.info('Routine waits: Madison has no model for it', { workspaceId, routineId: due.id, kind: due.kind });
    }
    return;
  }
  // The agent stopped answering at that question: the routine stays due.
  if (noModel === null && agent.mayGoOn && !agent.mayGoOn()) return;
  const lease = leaseOf({ due, now, log });
  const claim = { workspaceId, routineId: due.id, dueAt: due.nextRunAt };
  if (isTooLate({ agent, due, now })) {
    // A one-off waits for a person: Run now, or Delete. In one write, so that a late one cannot come round again by itself.
    const once = isOneOff(due);
    const change = { lastError: ROUTINE_WAITS.missed, ...(once ? { enabled: false } : {}) };
    const missed = await claimChatRoutine(db, { ...claim, nextRunAt: once ? null : lease, change });
    if (missed) logger.info('Routine too late to run', { routineId: due.id, kind: due.kind });
    return;
  }
  const routine = await claimChatRoutine(db, { ...claim, nextRunAt: lease });
  if (!routine) return;
  let state: ChatRoutineRunState;
  try {
    state = await runClaimed({ db, agent, routine, now, log });
    logger.info('Routine ran', { routineId: routine.id, kind: routine.kind, error: state.lastError ?? null });
  } catch (error) {
    const soon = agent.retryFirstMs !== undefined && now.getTime() + (due.lastError === null ? agent.retryFirstMs : RETRY_MS);
    const again = soon && soon < lease.getTime() ? new Date(soon) : undefined;
    const run = again ? 'not-started-soon' : 'not-started';
    state = {
      lastError: storedRoutineError({ where: `routine ${routine.id}`, error, log, run }),
      ...(again ? { nextRunAt: again } : {}),
    };
  }
  await settle({ db, routine, lease, state });
}
