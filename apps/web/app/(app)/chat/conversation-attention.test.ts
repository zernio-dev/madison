import { describe, expect, it } from 'vitest';
import { chatState } from './chat-state';
import { attentionOf, strongestAttention } from './conversation-attention';

describe('the state of a chat in the list', () => {
  it('comes from the status and the end of the last turn, as in the open chat', () => {
    expect(chatState({ status: 'queued' })).toBe('working');
    expect(chatState({ status: 'running', lastTurn: 'error' })).toBe('working');
    expect(chatState({ status: 'waiting' })).toBe('waiting');
    expect(chatState({ status: 'idle', lastTurn: 'error' })).toBe('failed');
    expect(chatState({ status: 'idle', lastTurn: 'interrupted' })).toBe('stopped');
    expect(chatState({ status: 'idle', lastTurn: 'success' })).toBeNull();
    expect(chatState({ status: 'idle' })).toBeNull();
    expect(chatState({ status: 'closed', lastTurn: 'error' })).toBeNull();
  });
  it('shows news of a chat whose turn is over, also beside the way it ended', () => {
    const row = { lastSeq: 9, seenSeq: 4, open: false };
    expect(attentionOf({ ...row, state: 'working' })).toEqual({ state: 'working', unread: false });
    expect(attentionOf({ ...row, state: 'waiting' })).toEqual({ state: 'waiting', unread: false });
    expect(attentionOf({ ...row, state: 'failed' })).toEqual({ state: 'failed', unread: true });
    expect(attentionOf({ ...row, state: null })).toEqual({ state: null, unread: true });
    expect(attentionOf({ ...row, state: null, seenSeq: 9 })).toEqual({ state: null, unread: false });
    expect(attentionOf({ ...row, state: null, seenSeq: 9, marked: true })).toEqual({ state: null, unread: true });
    expect(attentionOf({ ...row, state: null, open: true })).toEqual({ state: null, unread: false });
  });
  it('gives a closed folder the state that needs a person first', () => {
    const chats = (['stopped', 'failed', 'working', 'waiting'] as const).map((state) => ({ state, unread: false }));
    expect(strongestAttention(chats).state).toBe('waiting');
    expect(strongestAttention(chats.slice(0, 3)).state).toBe('working');
    expect(strongestAttention(chats.slice(0, 2)).state).toBe('failed');
    expect(strongestAttention([...chats.slice(0, 1), { state: null, unread: true }])).toEqual({ state: null, unread: true });
  });
});
