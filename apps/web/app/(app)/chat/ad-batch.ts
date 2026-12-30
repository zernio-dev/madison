'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { toast } from '@/components/ui/sonner';
import { batchOrder, type StagedAdChange } from './ad-change-tree';
import { ChatApiError, ConfirmNotSent, type ConfirmedTogether, type PushedChange } from './chat-api';
import type { Decision, RowState } from './staged-change-view';

/**
 * The batches of changes that a person confirms or discards, by chat. They belong to the open page and not to the panel: a batch goes on when
 * the person looks at another tab or chat. Changes that Madison took go on without the page.
 */

/** Sends one decision; the demo passes a fake, so nothing it shows reaches an ad network. */
export type DecideChange = (input: { changeId: string; decision: Decision; seen?: string }) => Promise<'in_progress' | void>;

/** Confirms several changes with one call, in this order. */
export type ConfirmTogether = (changes: { changeId: string; seen: string }[]) => Promise<ConfirmedTogether>;

export interface Batch {
  decision: Decision;
  order: StagedAdChange[];
  states: ReadonlyMap<string, RowState>;
  finished: boolean;
}

const batches = new Map<string, Batch>();
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useAdBatch = (chat: string): Batch | null =>
  useSyncExternalStore(
    subscribe,
    () => batches.get(chat) ?? null,
    () => null,
  );

export const isSending = (batch: Batch | null) => batch !== null && [...batch.states.values()].some(({ kind }) => kind === 'running');

/** Takes these changes out of the batch of a chat: a person stopped them before they were sent, so they stand as before it. */
export function forgetInBatch(chat: string, ids: string[]): void {
  const batch = batches.get(chat);
  if (!batch) return;
  const gone = new Set(ids);
  batches.set(chat, {
    ...batch,
    order: batch.order.filter(({ id }) => !gone.has(id)),
    states: new Map([...batch.states].filter(([id]) => !gone.has(id))),
  });
  tell();
}

/** The end of a batch waits so long for the list. */
const LIST_WAIT_MS = 10_000;

/** Whether the answer leaves open if the change was sent: a lost connection, or an error of a server between. */
const mayBeSent = (failure: unknown) => !(failure instanceof ChatApiError) || (failure.status >= 500 && failure.status !== 503);

const refusedBy = (failure: unknown, decision: Decision): RowState => ({
  kind: 'failed',
  decision,
  message: failure instanceof Error ? failure.message : String(failure),
  mayBeSent: mayBeSent(failure),
  notSent: failure instanceof ConfirmNotSent,
});

/**
 * Confirms several changes with one call, parents first: Madison sends them alone from there on. The rest goes one after another with the call for
 * one change, and keeps going past a refusal so one stale change never blocks the others: a discard, and a Madison that takes one at a time.
 */
export async function runBatch({
  chat,
  decision,
  changes,
  decide,
  confirmTogether = null,
  onRefused,
  onDecided,
}: {
  chat: string;
  decision: Decision;
  changes: StagedAdChange[];
  decide: DecideChange;
  confirmTogether?: ConfirmTogether | null;
  /** An approve that was refused. */
  onRefused: (changeId: string) => void;
  /** After each answer: reads the list again, which says how a change ended that was not told as done. */
  onDecided: () => unknown;
}): Promise<void> {
  const order = batchOrder(changes);
  const states = new Map<string, RowState>(order.map((change) => [change.id, { kind: 'waiting', decision }]));
  const show = (finished: boolean) => {
    batches.set(chat, { decision, order, states: new Map(states), finished });
    tell();
  };
  const refuse = (id: string, state: RowState) => {
    states.set(id, state);
    if (decision === 'approve') onRefused(id);
  };
  /** False: nothing was done, and they go one by one. */
  const sendTogether = async (send: ConfirmTogether): Promise<boolean> => {
    for (const { id } of order) states.set(id, { kind: 'running', decision });
    show(false);
    try {
      const answer = await send(order.map(({ id, version }) => ({ changeId: id, seen: version ?? '' })));
      if (answer.oneByOne) {
        for (const { id } of order) states.set(id, { kind: 'waiting', decision });
        return false;
      }
      for (const { id } of order) states.set(id, { kind: 'started', decision });
      for (const { changeId, error, notSent, mayBeSent: isOpen } of answer.refused)
        refuse(changeId, { kind: 'failed', decision, message: error, mayBeSent: isOpen ?? false, notSent });
    } catch (failure) {
      for (const { id } of order) refuse(id, refusedBy(failure, decision));
    }
    return true;
  };
  let listed: Promise<unknown> = Promise.resolve();
  const readList = () => {
    listed = Promise.resolve(onDecided()).catch(() => {});
  };
  if (decision === 'approve' && order.length > 1 && confirmTogether && (await sendTogether(confirmTogether))) readList();
  else
    for (const { id, version } of order) {
      states.set(id, { kind: 'running', decision });
      show(false);
      try {
        const said = await decide({ changeId: id, decision, ...(decision === 'approve' ? { seen: version } : {}) });
        states.set(id, { kind: said === 'in_progress' ? 'started' : 'done', decision });
      } catch (failure) {
        refuse(id, refusedBy(failure, decision));
      }
      readList();
    }
  // The notice goes by the list, so it waits for it, and not for ever.
  await Promise.race([listed, new Promise((resolve) => setTimeout(resolve, LIST_WAIT_MS))]);
  show(true);
}

/** How the confirmed changes of a chat stand by its list, by change. */
export type Standing = ReadonlyMap<string, PushedChange['outcome'] | 'not_sent'>;

type End = 'done' | 'failed' | 'unknown' | 'refused' | 'not_sent';

/** Null while the change is not decided, or still on its way. */
function endOf(state: RowState | undefined, outcome: PushedChange['outcome'] | 'not_sent' | undefined): End | null {
  if (state?.kind === 'done') return 'done';
  if (state?.kind !== 'started' && state?.kind !== 'failed') return null;
  if (outcome === 'waiting' || outcome === 'in_progress') return null;
  // Refused, and nobody read how the change stands since.
  if (outcome === 'unknown' && state.kind === 'failed' && !state.mayBeSent) return 'refused';
  if (outcome === 'not_sent' && state.kind === 'failed' && !state.mayBeSent) return state.notSent ? 'not_sent' : 'refused';
  if (outcome) return outcome === 'pushed' ? 'done' : outcome;
  if (state.kind === 'started') return null;
  if (state.mayBeSent) return 'unknown';
  return state.notSent ? 'not_sent' : 'refused';
}

const PROBLEMS: Record<Exclude<End, 'done'>, { one: string; some: string }> = {
  failed: { one: 'The change failed.', some: 'changes failed.' },
  refused: { one: 'The change was not confirmed.', some: 'changes not confirmed.' },
  not_sent: { one: 'The change was not sent.', some: 'changes not sent.' },
  unknown: { one: 'The result of the change is unknown.', some: 'changes have an unknown result.' },
};

/**
 * The one line that a batch ends with, with counts only: each row holds its own reason. Null until every change has ended, so nothing says
 * that a change is on the ad network before Zernio does.
 */
export function batchNotice({ batch, standing }: { batch: Batch; standing: Standing }): { tone: 'success' | 'error'; text: string } | null {
  const { decision, order, states, finished } = batch;
  if (!finished || order.length === 0) return null;
  const ends = order.map(({ id }) => endOf(states.get(id), standing.get(id)));
  if (ends.includes(null)) return null;
  const problems = ends.filter((end) => end !== 'done');
  const all = `${order.length} ${order.length === 1 ? 'change' : 'changes'}`;
  if (problems.length === 0)
    return { tone: 'success', text: `${all} ${decision === 'approve' ? 'confirmed on the ad network' : 'discarded'}.` };
  const [first] = problems;
  const words =
    decision === 'reject'
      ? { one: 'The change was not discarded.', some: 'changes not discarded.' }
      : problems.every((end) => end === first)
        ? PROBLEMS[first!]
        : { one: '', some: 'changes have a problem.' };
  return { tone: 'error', text: order.length === 1 ? words.one : `${problems.length} of ${all.replace(/ changes?$/, '')} ${words.some}` };
}

const told = new WeakSet<Batch>();

/** Tells the end of the batch of this chat, once. `stopped`: a person took these back, here or on another page, so they are no part of it. */
export function useBatchNotice({ chat, standing, stopped = [] }: { chat: string; standing: Standing; stopped?: string[] }): void {
  const batch = useAdBatch(chat);
  const back = batch?.finished ? stopped.filter((id) => batch.states.get(id)?.kind === 'started').join(' ') : '';
  useEffect(() => {
    if (back) forgetInBatch(chat, back.split(' '));
  }, [chat, back]);
  const notice = batch && batchNotice({ batch, standing });
  const tone = notice?.tone ?? null;
  const text = notice?.text ?? null;
  useEffect(() => {
    if (!batch || !text || told.has(batch)) return;
    told.add(batch);
    if (tone === 'success') toast.success(text, { duration: 8000 });
    else toast.error(text);
  }, [batch, tone, text]);
  // The rows of an ended batch keep their reasons while the person looks at this chat.
  useEffect(
    () => () => {
      const last = batches.get(chat);
      if (last?.finished && (told.has(last) || last.order.length === 0)) batches.delete(chat);
    },
    [chat],
  );
}
