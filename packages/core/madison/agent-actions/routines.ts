import { z } from 'zod';
import { ApiError } from '../../api/errors';
import { ErrorCodes } from '../../api/error-codes';
import { getDb } from '@madison/core/db';
import type { ChatRoutine } from '../chat/contract';
import { createChatRoutine, updateChatRoutine } from '../chat/edit-routine';
import { listChatRoutines } from '../chat/list-routines';
import { toChatRoutine } from '../chat/map-rows';
import { chatRoutineDraftSchema, type ChatRoutineDraft } from '../chat/routine-draft';
import { changesWork } from '../chat/routine-work';
import { DELETED_CHAT_DAYS } from '../config';
import { whoIs } from '../owner-identity';
import { findChatRoutine, markChatRoutineDeleted } from '../repositories/chat-routines.repository';
import { type AgentActionHandler, agentObjectId, parseAgentInput } from './contract';

/** The fields staff set in the routine dialog; the rest (next run, last run, errors) is the scheduler's. */
const DRAFT_FIELDS = ['name', 'prompt', 'scope', 'schedule', 'thread', 'enabled'] as const;
type DraftField = (typeof DRAFT_FIELDS)[number];

const draftOf = (routine: ChatRoutine): Pick<ChatRoutine, DraftField> => ({
  name: routine.name,
  prompt: routine.prompt,
  scope: routine.scope,
  schedule: routine.schedule,
  thread: routine.thread,
  enabled: routine.enabled,
});

/** What the agent reads of a routine: what it would change, and how its runs went. */
const summaryOf = (routine: ChatRoutine) => ({
  id: routine.id,
  ...draftOf(routine),
  createdBy: routine.userEmail,
  nextRunAt: routine.nextRunAt,
  lastRunAt: routine.lastRunAt,
  lastError: routine.lastError,
});

/** A prompt longer than this is shortened in the list; ask for the one routine to read it whole. */
const LIST_PROMPT_CHARS = 400;
const listInputSchema = z
  .object({
    routineId: agentObjectId('routineId').optional(),
    limit: z.number().int().min(1).max(100).optional().default(20),
    offset: z.number().int().min(0).optional().default(0),
  })
  .strict();

/**
 * The routines in name order, as the sidebar lists them: at most `limit` from `offset`, long prompts shortened, and
 * `more` saying how many come after. With `routineId`, that one routine with its whole prompt.
 */
export const listRoutines: AgentActionHandler = async ({ caller, input }) => {
  const { routineId, limit, offset } = parseAgentInput(listInputSchema, input);
  const { items } = await listChatRoutines({ workspaceId: caller.workspaceId });
  if (routineId) {
    const routine = items.find((item) => item.id === routineId);
    if (!routine)
      throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'Routine not found', param: 'routineId' });
    return { result: { routines: [summaryOf(routine)], total: items.length, more: 0 } };
  }
  const page = items.slice(offset, offset + limit).map((routine) => {
    const summary = summaryOf(routine);
    return routine.prompt.length > LIST_PROMPT_CHARS
      ? { ...summary, prompt: `${routine.prompt.slice(0, LIST_PROMPT_CHARS)}…`, promptShortened: true }
      : summary;
  });
  return { result: { routines: page, total: items.length, more: Math.max(0, items.length - offset - page.length) } };
};

/** The same draft and the same checks as the staff dialog (`POST /api/chat/routines`); the chat's staff member owns it. */
export const createRoutine: AgentActionHandler = async ({ caller, input }) => {
  const draft = parseAgentInput(chatRoutineDraftSchema.strict(), input);
  const routine = await createChatRoutine({ workspaceId: caller.workspaceId, draft, userEmail: caller.staffEmail });
  return { result: { routine: summaryOf(routine) }, change: { target: `routine/${routine.id}`, before: null, after: draftFields(draft) } };
};

/** Only the fields named change; each is then checked with the rest of the routine as the dialog would save it. */
const routineChangeSchema = z
  .object({
    routineId: agentObjectId('routineId'),
    name: z.unknown().optional(),
    prompt: z.unknown().optional(),
    scope: z.unknown().optional(),
    schedule: z.unknown().optional(),
    thread: z.unknown().optional(),
    enabled: z.unknown().optional(),
  })
  .strict();

const draftFields = (draft: Record<DraftField, unknown>): Record<DraftField, unknown> => ({
  name: draft.name,
  prompt: draft.prompt,
  scope: draft.scope,
  schedule: draft.schedule,
  thread: draft.thread,
  enabled: draft.enabled,
});

const routineNotFound = () =>
  new ApiError({
    code: ErrorCodes.RESOURCE_NOT_FOUND,
    status: 404,
    message: 'No such routine. list_routines gives the ids.',
    param: 'routineId',
  });

const textNeeded = (runsFor: string, unseen: string[]) =>
  new ApiError({
    code: ErrorCodes.INVALID_RESOURCE_STATE,
    status: 409,
    message: `This routine runs in the name of ${whoIs(runsFor)}. With this change it runs in the name of the person who asks: read the whole routine with list_routines and call edit_routine again with its ${unseen.join(' and ')} too, so that they see what runs in their name. Nothing was changed.`,
    param: unseen[0],
  });

/**
 * Changes a routine as the staff dialog does (`PATCH /api/chat/routines/:id`): the merged routine passes the same draft
 * schema, and saving reschedules it from now. Follow-ups are one-offs bound to a chat, not routines: refused as not found.
 */
export const editRoutine: AgentActionHandler = async ({ caller, input }) => {
  const { routineId, ...change } = parseAgentInput(routineChangeSchema, input);
  const named = DRAFT_FIELDS.filter((field) => Object.hasOwn(change, field));
  if (named.length === 0) {
    throw new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, message: `Name at least one field to change: ${DRAFT_FIELDS.join(', ')}` });
  }
  const seen: { current?: Pick<ChatRoutine, DraftField>; draft?: ChatRoutineDraft } = {};
  const routine = await updateChatRoutine({
    workspaceId: caller.workspaceId,
    routineId,
    editor: caller.staffEmail,
    draft: (row) => {
      if (row.kind !== 'routine') throw routineNotFound();
      const current = draftOf(toChatRoutine(row));
      const draft = parseAgentInput(chatRoutineDraftSchema, {
        ...current,
        ...Object.fromEntries(named.map((field) => [field, change[field]])),
      });
      // The card shows the call: a text that is not in it would run in the name of a person who did not see it. Campaign names are such texts.
      const unseen = [
        ...(named.includes('prompt') ? [] : ['prompt']),
        ...(named.includes('scope') || !current.scope?.campaigns?.length ? [] : ['scope']),
      ];
      if (row.userEmail !== caller.staffEmail && unseen.length > 0 && changesWork(current, draft)) throw textNeeded(row.userEmail, unseen);
      Object.assign(seen, { current, draft });
      return draft;
    },
  });
  if (!routine || !seen.current || !seen.draft) throw routineNotFound();
  const before = draftFields(seen.current);
  const after = draftFields(seen.draft);
  return {
    result: { routine: summaryOf(routine) },
    change: {
      target: `routine/${routineId}`,
      before: Object.fromEntries(named.map((field) => [field, before[field]])),
      after: Object.fromEntries(named.map((field) => [field, after[field]])),
    },
  };
};

/** `name` is the routine's own: staff see it on the card, and a routine whose name differs is not the one they approved. */
const deleteRoutineSchema = z.object({ routineId: agentObjectId('routineId'), name: z.string().min(1) }).strict();

/**
 * Moves a routine to Deleted, as the staff UI does (`DELETE /api/chat/routines/:id`): it no longer runs (a run already started finishes) and its
 * past chats stay. Staff can restore it there for `DELETED_CHAT_DAYS` days (it comes back paused); then the daily purge
 * removes it. Never a delete for good: only staff can do that, in Deleted. Follow-ups are refused as not found, as in
 * edit_routine.
 */
export const deleteRoutine: AgentActionHandler = async ({ caller, input }) => {
  const { routineId, name } = parseAgentInput(deleteRoutineSchema, input);
  const row = await findChatRoutine(getDb(), { workspaceId: caller.workspaceId, routineId });
  if (!row || row.kind !== 'routine') throw routineNotFound();
  if (row.name !== name) {
    throw new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: `Routine ${routineId} is named "${row.name}", not "${name}": nothing was deleted. Check it with list_routines and ask again.`,
      param: 'name',
    });
  }
  const deleted = await markChatRoutineDeleted(getDb(), { workspaceId: caller.workspaceId, routineId, now: new Date() });
  if (!deleted?.deletedAt) throw routineNotFound();
  return {
    result: {
      routineId,
      name: row.name,
      deleted: true,
      restorableForDays: DELETED_CHAT_DAYS,
      note: `Moved to Deleted: it no longer runs. Staff can restore it from Deleted in Madison's web app for ${DELETED_CHAT_DAYS} days; it comes back paused. You cannot restore it or delete it for good.`,
    },
    change: {
      target: `routine/${routineId}`,
      before: { name: row.name, enabled: row.enabled, nextRunAt: row.nextRunAt, deletedAt: null },
      after: { name: row.name, enabled: false, nextRunAt: null, deletedAt: deleted.deletedAt },
    },
  };
};
