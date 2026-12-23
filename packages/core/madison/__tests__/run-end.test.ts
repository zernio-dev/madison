import { describe, expect, it } from 'vitest';

import { runEndOf } from '../chat/run-end';

const said = (text: string) => ({ type: 'assistant.message', payload: { content: [{ type: 'text', text }] } });
const failed = (message: string, code = 'cloud_notice') => ({ type: 'error', payload: { code, message } });

describe('runEndOf', () => {
  it('gives the last words: an error of the run, or what Madison said', () => {
    expect(runEndOf([])).toBeNull();
    expect(runEndOf([said('I look.'), said('The page could not be fetched.')])).toEqual({
      text: 'The page could not be fetched.',
      error: false,
    });
    const credit = "Madison's Anthropic account reached its limit or has no credit left.";
    expect(runEndOf([said('I look.'), failed(credit)])).toEqual({ text: credit, error: true });
  });

  it('takes no plain line of Madison for the end of a run', () => {
    const line = { type: 'error', payload: { code: 'cloud_notice', message: 'About 20 minutes are left.', info: true } };
    expect(runEndOf([line])).toBeNull();
    expect(runEndOf([failed('No credit left.'), line])).toEqual({ text: 'No credit left.', error: true });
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
