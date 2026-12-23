import { describe, expect, it } from 'vitest';

import { NoAnswerError } from '@/libs/timed-fetch';
import { ChatApiError } from './chat-api';
import { ROUTINE_ISSUES } from '@madison/core/madison/chat/routine-issues';
import { NoModelGiven } from '../model-provider/model-need';
import { saveOrExplain } from './routine-errors';

const save = (error: Error) => saveOrExplain({ save: () => Promise.reject(error), values: { name: '' }, gone: 'It is gone.' });
const refused = (status: number, message: string) => new ChatApiError({ status, message, param: null });

describe('what a routine dialog says of a save that did not end well', () => {
  it('keeps the words of a save with no answer: it can still be done', async () => {
    const error = new NoAnswerError('It may still be done: look before you try again.', true, null);
    await expect(save(error)).rejects.toThrow('It may still be done: look before you try again.');
    await expect(save(refused(504, 'Reload the chat to see whether it was sent.'))).rejects.toThrow('Reload the chat');
  });
  it('keeps the words of the server when it failed, and when the refusal is not about a field', async () => {
    for (const [status, words] of [
      [500, 'Something went wrong in Madison. Try again in a minute. (Error ID: ab12)'],
      [403, 'This workspace is suspended.'],
      [409, 'Finish the set-up of Madison first.'],
    ] as const)
      await expect(save(refused(status, words))).rejects.toThrow(words);
    await expect(save(refused(400, 'Expected string, received null'))).rejects.toThrow('Check the fields and try again.');
  });
  it('says nothing, and keeps the form, when the person gave no model', async () => {
    expect(await save(new NoModelGiven('Madison needs a model first.'))).toEqual({ fieldErrors: {} });
  });
  it('says in its own words that nothing answered, or that the routine is gone', async () => {
    await expect(save(new TypeError('Failed to fetch'))).rejects.toThrow("Madison couldn't be reached. Try again.");
    await expect(save(refused(404, 'x'))).rejects.toThrow('It is gone.');
  });
  it('says that the workspace has all the routines it can have', async () => {
    await expect(save(refused(409, ROUTINE_ISSUES.tooMany))).rejects.toThrow('the most it can have. Delete one, then try again.');
  });
});
