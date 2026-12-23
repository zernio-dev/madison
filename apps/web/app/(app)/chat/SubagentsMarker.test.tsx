// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEvent } from '@madison/core/madison';
import { applyEvent, emptyTranscript, openChatState, type Subagent } from './transcript';

// The scroll container, the token renderer and the animated mark are not what these tests are about.
vi.mock('@/components/ai-elements/conversation', () => ({
  Conversation: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ConversationContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ConversationEmptyState: () => null,
  ConversationScrollButton: () => null,
}));
vi.mock('./CatalogMenu', () => ({ CatalogText: ({ text }: { text: string }) => <p>{text}</p> }));

import { ChatThread } from './ChatThread';
import { describeSubagents, SubagentsMarker } from './SubagentsMarker';

afterEach(cleanup);

const task = (taskId: string, status: Subagent['status'], background = true): Subagent => ({
  taskId,
  description: `Write ${taskId} file`,
  status,
  background,
});

describe('subagents marker', () => {
  it('says how many subagents run, and when only background ones keep the turn open', () => {
    expect(describeSubagents({ tasks: [task('a', 'running')], replyDone: false })).toBe('1 subagent running');
    expect(describeSubagents({ tasks: [task('a', 'running'), task('b', 'running')], replyDone: false })).toBe('2 subagents running');
    expect(describeSubagents({ tasks: [task('a', 'running'), task('b', 'completed'), task('c', 'running')], replyDone: false })).toBe(
      '2 of 3 subagents running',
    );
    expect(describeSubagents({ tasks: [task('a', 'running'), task('b', 'running'), task('c', 'failed')], replyDone: true })).toBe(
      'Reply done; 2 background agents still running',
    );
    expect(describeSubagents({ tasks: [task('a', 'running', false)], replyDone: true })).toBe('1 subagent running');
    expect(describeSubagents({ tasks: [task('a', 'completed')], replyDone: false })).toBe('Subagent finished');
    expect(describeSubagents({ tasks: [task('a', 'completed'), task('b', 'stopped')], replyDone: true })).toBe('All 2 subagents finished');
  });
  it('lists each subagent by its label with how it stands', () => {
    render(
      <SubagentsMarker
        subagents={{
          tasks: [task('pricing', 'running'), task('icp', 'completed'), task('site', 'failed'), task('copy', 'stopped')],
          replyDone: true,
        }}
      />,
    );
    const marker = screen.getByRole('region', { name: 'Subagents' });
    expect(within(marker).getByRole('status').textContent).toBe('Reply done; 1 background agent still running');
    const rows = within(marker)
      .getAllByRole('listitem')
      .map((row) => row.textContent);
    expect(rows).toEqual([
      'Write pricing file, runningbackground',
      'Write icp file, done',
      'Write site file, failed',
      'Write copy file, stopped',
    ]);
  });
});

describe('subagents in the chat thread', () => {
  const SESSION_ID = '65f0000000000000000000ab';
  const stored = (seq: number, type: string, payload: Record<string, unknown>): ChatEvent => ({
    seq,
    sessionId: SESSION_ID,
    ts: '2026-12-09T10:00:00.000Z',
    type,
    payload,
  });
  const play = (events: ChatEvent[]) => events.reduce(applyEvent, emptyTranscript({ status: 'idle', permissionMode: 'default' }));
  const asked = stored(1, 'user.message', {
    messageId: 'u1',
    text: 'Refresh the product files',
    images: [],
    userEmail: 'staff@example.com',
  });
  const replied = stored(4, 'assistant.message', {
    messageId: 'a1',
    content: [{ type: 'text', text: 'Two writers are updating the files.' }],
  });
  const listed = (seq: number, statuses: Subagent['status'][], replyDone: boolean) =>
    stored(seq, 'session.subagents', {
      tasks: statuses.map((status, index) => ({
        taskId: `t${index}`,
        toolUseId: null,
        description: `Writer ${index + 1}`,
        subagentType: 'general-purpose',
        background: true,
        status,
      })),
      replyDone,
    });
  const show = (events: ChatEvent[]) =>
    render(
      <ChatThread
        transcript={play(events)}
        state={openChatState({ transcript: play(events), sending: false, liveSince: 0 })}
        loading={false}
        liveSince={0}
        outgoing={null}
        respondingTo={null}
        onRespond={vi.fn()}
      />,
    );

  it('shows the marker from the history while the reply is done and background subagents run, and that the chat works', () => {
    show([
      asked,
      stored(2, 'session.status', { status: 'running' }),
      listed(3, ['running', 'running'], false),
      replied,
      listed(5, ['running', 'completed'], true),
    ]);
    // One line says it: the box has the list only.
    expect(screen.getAllByRole('status').map((line) => line.textContent)).toEqual([
      expect.stringMatching(/^Working.*Finishing work in the background$/),
    ]);
    const marker = screen.getByRole('region', { name: 'Subagents' });
    expect(marker.textContent).toBe('Writer 1, runningWriter 2, done');
  });
  it('keeps the heading of the marker while the line above says something else', () => {
    const running = [asked, stored(2, 'session.status', { status: 'running' })];
    show([...running, listed(3, ['running', 'completed'], false)]);
    expect(screen.getByText('1 of 2 subagents running')).toBeTruthy();
    cleanup();
    const card = stored(6, 'request.opened', { requestId: 'q1', kind: 'question', toolUseId: 't1', questions: [] });
    show([...running, listed(3, ['running'], false), replied, listed(5, ['running'], true), card]);
    expect(screen.getByText('Waiting for you')).toBeTruthy();
    expect(screen.getByText('Reply done; 1 background agent still running')).toBeTruthy();
  });
  it('shows no marker once the turn has ended, nor in a chat from before subagents were reported', () => {
    show([
      asked,
      stored(2, 'session.status', { status: 'running' }),
      listed(3, ['completed'], true),
      stored(4, 'turn.completed', { status: 'success', result: 'Done', durationMs: 1, costUsd: 0 }),
      stored(5, 'session.status', { status: 'idle' }),
    ]);
    expect(screen.queryByRole('region', { name: 'Subagents' })).toBeNull();
    cleanup();
    show([asked, replied, stored(5, 'turn.completed', { status: 'success', result: 'Done', durationMs: 1, costUsd: 0 })]);
    expect(screen.queryByRole('region', { name: 'Subagents' })).toBeNull();
  });
});
