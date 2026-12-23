import { describe, expect, it } from 'vitest';
import type { ChatEvent } from '@madison/core/madison';
import { adoptQueued, describeQueued, queuedIn, requeue, turnOpen, type QueuedMessage } from './message-queue';
import { applyEvent, emptyTranscript } from './transcript';

const SESSION_ID = '65f0000000000000000000ab';
const stored = (seq: number, type: string, payload: Record<string, unknown>): ChatEvent => ({
  seq,
  sessionId: SESSION_ID,
  ts: '2026-12-07T10:00:00.000Z',
  type,
  payload,
});
const play = (events: ChatEvent[]) => events.reduce(applyEvent, emptyTranscript({ status: 'idle', permissionMode: 'default' }));
const asked = (seq: number, messageId = `u${seq}`) =>
  stored(seq, 'user.message', { messageId, text: 'Hi', images: [], userEmail: 'staff@example.com' });
const ended = (seq: number) => stored(seq, 'turn.completed', { status: 'success', result: 'Done', durationMs: 10, costUsd: 0 });
const status = (seq: number, value: string) => stored(seq, 'session.status', { status: value });
const queued = (id: string, sessionId: string | null, text = id): QueuedMessage => ({ id, sessionId, draft: { text, images: [] } });

describe('message queue', () => {
  it('holds while the turn runs and opens once it has ended', () => {
    expect(turnOpen({ transcript: play([asked(1), status(2, 'running')]), liveSince: 0 })).toBe(true);
    expect(turnOpen({ transcript: play([asked(1), status(2, 'running'), ended(3), status(4, 'idle')]), liveSince: 0 })).toBe(false);
  });
  it('holds while the reply is written but background subagents still run, and opens once the turn ends', () => {
    const background = stored(3, 'session.subagents', {
      tasks: [{ taskId: 't1', description: 'Write pricing file', status: 'running', background: true }],
      replyDone: true,
    });
    expect(turnOpen({ transcript: play([asked(1), status(2, 'running'), background]), liveSince: 0 })).toBe(true);
    expect(turnOpen({ transcript: play([asked(1), status(2, 'running'), background, ended(4), status(5, 'idle')]), liveSince: 0 })).toBe(
      false,
    );
  });
  it('holds in the gap between a live message and the status that says its turn runs', () => {
    expect(turnOpen({ transcript: play([asked(1)]), liveSince: 0 })).toBe(true);
  });
  it('lets a message the history held without an end pass on the status alone', () => {
    expect(turnOpen({ transcript: play([asked(1)]), liveSince: 1 })).toBe(false);
  });
  it('holds while a turn waits for a free slot or an answer', () => {
    expect(turnOpen({ transcript: play([status(1, 'queued')]), liveSince: 0 })).toBe(true);
    expect(turnOpen({ transcript: play([status(1, 'waiting')]), liveSince: 0 })).toBe(true);
  });
  it('is open in an empty conversation', () => {
    expect(turnOpen({ transcript: play([]), liveSince: 0 })).toBe(false);
  });
  it('keeps each conversation its own messages, in order', () => {
    const queue = [queued('a', SESSION_ID), queued('b', 'other'), queued('c', SESSION_ID)];
    expect(queuedIn(queue, SESSION_ID).map((message) => message.id)).toEqual(['a', 'c']);
  });
  it("moves what was queued behind a new conversation's first message into that conversation", () => {
    const queue = adoptQueued([queued('a', null), queued('b', 'other')], SESSION_ID);
    expect(queue.map((message) => message.sessionId)).toEqual([SESSION_ID, 'other']);
  });
  it('puts a message that did not go out back at the front', () => {
    expect(requeue([queued('b', SESSION_ID), queued('c', SESSION_ID)], queued('a', SESSION_ID)).map((message) => message.id)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });
  it('names a message by its text, or by its images when it has no text', () => {
    const image = new File(['x'], 'a.png', { type: 'image/png' });
    expect(describeQueued({ text: 'Check spend', images: [] })).toBe('Check spend');
    expect(describeQueued({ text: 'Check spend', images: [image] })).toBe('Check spend (+ 1 image)');
    expect(describeQueued({ text: '', images: [image, image] })).toBe('2 images');
  });
});
