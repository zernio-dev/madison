import { describe, expect, it } from 'vitest';

import { modelErrorKind, modelErrorText, reportError } from '@madison/errors';

import { runEndOf } from '../chat/run-end';

const said = (text: string) => ({ type: 'assistant.message', payload: { content: [{ type: 'text', text }] } });
const failed = (message: string, code = 'cloud_notice') => ({ type: 'error', payload: { code, message } });
const over = (status: string) => ({ type: 'turn.completed', payload: { status } });

describe('runEndOf', () => {
  it('gives the last words: an error of the run, or what Madison said', () => {
    expect(runEndOf([])).toBeNull();
    expect(runEndOf([said('I look.'), said('The page could not be fetched.')])).toEqual({
      text: 'The page could not be fetched.',
      error: false,
      failed: false,
    });
    const credit = 'Your Anthropic account has no credit left.';
    expect(runEndOf([said('I look.'), failed(credit)])).toEqual({ text: credit, error: true, failed: true });
  });

  it('takes no plain line of Madison for the end of a run', () => {
    const line = { type: 'error', payload: { code: 'cloud_notice', message: 'About 20 minutes are left.', info: true } };
    expect(runEndOf([line])).toBeNull();
    expect(runEndOf([failed('No credit left.'), line])).toEqual({ text: 'No credit left.', error: true, failed: true });
  });

  it('says that a run failed by how its last turn ended: a line about its files is no failure, and a later answer ends one', () => {
    const kept = failed('CLAUDE.md stays as it is.');
    expect(runEndOf([said('Done.'), kept, over('success')])).toMatchObject({ text: 'CLAUDE.md stays as it is.', failed: false });
    expect(runEndOf([failed('No credit left.'), over('error')])).toMatchObject({ failed: true });
    expect(runEndOf([failed('No credit left.'), over('error'), said('All done.'), over('success')])).toEqual({
      text: 'All done.',
      error: false,
      failed: false,
    });
    expect(runEndOf([said('I look.'), over('interrupted')])).toEqual({
      text: 'The build was stopped.',
      error: false,
      failed: false,
      stopped: true,
    });
    expect(runEndOf([said('I look.'), over('error')])).toEqual({ text: 'Something went wrong. Try again.', error: true, failed: true });
  });

  const asked = (text = '/company-brain https://danibikes.com/') => ({ type: 'user.message', payload: { text } });

  it('keeps the words of each turn apart: an old error is not the reason of a later one', () => {
    const first = [asked(), failed('No credit left.'), over('error')];
    expect(runEndOf([...first, asked(), over('error')])!.text).toBe('Something went wrong. Try again.');
    expect(runEndOf([...first, asked(), said('All done.'), over('success')])).toMatchObject({ text: 'All done.', failed: false });
    // A line that comes after the end of the turn changes nothing.
    expect(runEndOf([...first, failed('CLAUDE.md stays as it is.')])!.text).toBe('No credit left.');
  });

  it('a message of the person after the build: an answer ends it, a failed or a stopped one says nothing about it', () => {
    const good = [asked(), said('Your brain is ready.'), over('success')];
    const bad = [asked(), failed('No credit left.'), over('error')];
    const later = asked('What do we sell?');
    for (const status of ['error', 'interrupted']) {
      expect(runEndOf([...good, later, failed('Too busy.'), over(status)])).toEqual({
        text: 'Your brain is ready.',
        error: false,
        failed: false,
      });
      expect(runEndOf([...bad, later, failed('Too busy.'), over(status)])!.text).toBe('No credit left.');
    }
    // An answer to a question finishes no build; one that wrote the missing files does.
    expect(runEndOf([...bad, later, said('Bikes.'), over('success')])).toMatchObject({ text: 'No credit left.', failed: true });
    const wrote = { type: 'assistant.message', payload: { content: [{ type: 'tool_use', name: 'Write', input: {} }] } };
    expect(runEndOf([...bad, asked('Go on.'), wrote, said('It is ready.'), over('success')])).toMatchObject({
      text: 'It is ready.',
      failed: false,
    });
    // The names that the other CLIs give it.
    for (const name of ['Edit files', 'write_knowledge_file', 'mcp__madison__write_knowledge_file']) {
      const other = { type: 'assistant.message', payload: { content: [{ type: 'tool_use', name, input: {} }] } };
      expect(runEndOf([...bad, asked('Go on.'), other, said('It is ready.'), over('success')])!.failed, name).toBe(false);
    }
    expect(runEndOf([...bad, asked('Go on.'), wrote, over('error'), later, said('Bikes.'), over('success')])!.failed).toBe(true);
    expect(runEndOf([...bad, later, said('Bikes.')])!.text).toBe('No credit left.');
    // Written while the build still worked: the turn that ends first is the build's.
    expect(runEndOf([asked(), later, failed('No credit left.'), over('error'), said('Bikes.')])!.text).toBe('No credit left.');
    expect(runEndOf([asked(), later, over('error'), failed('Too busy.'), over('error')])!.text).toBe('Something went wrong. Try again.');
  });

  it("the chat's own words fit a page with a button", () => {
    const words = (message: string) => runEndOf([asked(), failed(message), over('error')])!.text;
    expect(words('This answer was stopped after 30 minutes. Ask for less in one message.')).toBe(
      'The build was stopped after 30 minutes. Try again.',
    );
    // `The turn`: the words of an older Madison, in the chats that are stored.
    for (const run of ['This answer', 'The turn']) {
      expect(words(`${run} read or wrote too much at once and was stopped. Ask for less in one message.`)).toBe(
        'The build read or wrote too much at once and was stopped. Try again.',
      );
      expect(words(`${run} took longer than 10 minutes and was stopped.`)).toBe('The build took longer than 10 minutes and was stopped.');
    }
    expect(words("Nobody answered Madison's question in time, so the turn stopped. Write in the chat to go on.")).toBe(
      "Nobody answered Madison's question in time, so the build stopped. Try again.",
    );
    expect(words('Nobody answered the card for Bash in time, so it did not run. Ask again in the chat.')).toBe(
      'Nobody answered the card for Bash in time, so it did not run. Try again.',
    );
    expect(words('Claude Code has no working login. Log in to Claude, then try again (docs/user/claude-login.md).')).toBe(
      'Claude Code has no working login. Log in to Claude, then try again.',
    );
    expect(words('Your message did not run. Madison is paused for this workspace. Write to zernio.com/support.')).toBe(
      'Madison is paused for this workspace. Write to zernio.com/support.',
    );
    for (const limit of [
      'Stopped: Madison is paused for this workspace because of unusually high use. It starts again at 2026-12-24 00:00 UTC.',
      'Stopped: this workspace reached its limit of 5 hours of agent time a day. It starts again at 2026-12-24 00:00 UTC.',
      'Stopped: limit reached (5 hours of agent time per day), try again at 2026-12-24 00:00 UTC.',
    ])
      expect(words(limit)).toBe(limit);
    expect(words('The model did not answer. (Error ID: ABCD2345) Try again.')).toBe('The model did not answer. Try again.');
  });

  it('a conversation that is lost is not the reason beside a real one', () => {
    const lost = failed(
      'Madison could not open the saved conversation again. Your next message starts a new one, without what was said before.',
      'notice',
    );
    expect(runEndOf([asked(), failed('No credit left.'), lost, over('error')])!.text).toBe('No credit left.');
    expect(runEndOf([asked(), lost, failed('No credit left.'), over('error')])!.text).toBe('No credit left.');
    expect(runEndOf([asked(), lost, over('error')])!.text).toBe('Madison could not open the saved conversation again.');
  });

  const reason = (provider: 'claude' | 'codex' | 'gemini', kind: Parameters<typeof modelErrorText>[0]['kind'], code = 'internal') => {
    const { text } = reportError({ where: 'test', error: 'raw', text: modelErrorText({ provider, kind, run: 'chat' }), log: () => {} });
    return runEndOf([failed(text, code), over('error')]);
  };

  it.each([
    [
      'gemini',
      '429 {"error":{"code":429,"message":"You exceeded your current quota for input tokens per day.","status":"RESOURCE_EXHAUSTED"}}',
      /^Google refused this request\. The owner can check the key, its quota and its billing at Google\.$/,
    ],
    [
      'codex',
      'Quota exceeded. Check your plan and billing details.',
      /^OpenAI refused this request\. The owner can check the key, its quota and its billing at OpenAI\.$/,
    ],
    ['codex', '401 Incorrect API key provided: made-up.', /^OpenAI refused the key that Madison uses\./],
    ['gemini', '403 {"error":{"status":"PERMISSION_DENIED"}}', /^Google refused the key that Madison uses\./],
    ['claude', '401 {"error":{"type":"authentication_error"}}', /^Anthropic refused the key that Madison uses\./],
    [
      'claude',
      '400 {"error":{"type":"invalid_request_error","message":"Your credit balance is too low"}}',
      /^Your Anthropic account has no credit left\./,
    ],
    [
      'claude',
      '400 {"error":{"type":"invalid_request_error","message":"made-up"}}',
      /^The build is not finished, and Madison does not know why\. Try again\.$/,
    ],
  ] as const)('%s: %s says why the run failed', (provider, raw, says) => {
    const end = reason(provider, modelErrorKind({ text: raw }));
    expect(end).toMatchObject({ error: true, failed: true });
    expect(end!.text).toMatch(says);
    expect(end!.text).not.toMatch(/made-up|\d{3}|error|message/i);
  });

  it('gives the words for a page with a button: no message to send, no error id', () => {
    expect(reason('codex', 'credit', 'cloud_notice')!.text).toBe(
      'Your OpenAI account has no credit left. The owner can add credit at OpenAI.',
    );
    expect(reason('claude', 'other')!.text).toBe('The build is not finished, and Madison does not know why. Try again.');
    // As an older Madison stored it.
    expect(
      runEndOf([
        failed('Madison could not finish this answer. Send your message again. If it fails again, start a new chat.', 'cloud_notice'),
        over('error'),
      ])!.text,
    ).toBe('The model stopped before it finished. Try again.');
    expect(reason('claude', 'too-long')).toEqual({
      text: 'This chat is too long for the model.',
      error: true,
      failed: true,
      chatOver: true,
    });
    for (const provider of ['claude', 'codex', 'gemini'] as const)
      for (const kind of [
        'key',
        'login',
        'no-key',
        'plan',
        'credit',
        'limit',
        'no-quota',
        'day',
        'busy',
        'overloaded',
        'down',
        'too-long',
        'model',
        'feature',
        'place',
        'other',
      ] as const) {
        expect(reason(provider, kind)!.text).not.toMatch(/message|Error ID|this answer|new chat/i);
        expect(reason(provider, kind)!.failed).toBe(true);
      }
  });

  it('shows no raw error, no tool call, and not a whole answer', () => {
    expect(runEndOf([failed('{"type":"error","request_id":"req_1"}', 'internal')])!.text).not.toContain('req_1');
    expect(runEndOf([{ type: 'assistant.message', payload: { content: [{ type: 'tool_use', name: 'web_fetch' }] } }])).toBeNull();
    expect(runEndOf([said('a'.repeat(900))])!.text).toHaveLength(401);
    expect(
      runEndOf([
        { type: 'assistant.message', payload: null },
        { type: 'turn.completed', payload: {} },
      ]),
    ).toBeNull();
  });
});
