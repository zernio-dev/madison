import { afterEach, expect, it, vi } from 'vitest';

import { fakeProviderError, leaksIn } from '@madison/errors/leaks';

import { failedAnswer } from './failure';

afterEach(() => vi.restoreAllMocks());

const ID = /\(Error ID: ([A-Z0-9]{8})\)/;

it('answers a page and an API call in plain words, with an id that is in the log', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const page = failedAnswer(new Request('https://app.example/app'), new Error(fakeProviderError()));
  const html = await page.text();
  expect([page.status, page.headers.get('content-type')]).toEqual([503, 'text/html; charset=utf-8']);
  expect(html).toContain('Madison does not answer right now. Try again in a minute.');
  expect(leaksIn(html.replace(/<[^>]*>/g, ' ').replace(/body\{.*?\}\}?/g, ''))).toEqual([]);
  expect(log).toHaveBeenLastCalledWith(expect.stringContaining(`error ${ID.exec(html)?.[1]} web Worker, GET: `));

  const api = failedAnswer(new Request('https://app.example/api/rules', { method: 'POST' }), new Error('no database'));
  const { error } = (await api.json()) as { error: string };
  expect(api.status).toBe(503);
  expect(error).toMatch(
    /^Madison does not answer right now\. It may still be done: look before you try again\. \(Error ID: [A-Z0-9]{8}\)$/,
  );
});

it('answers the way back from Google as a page', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const headers = { accept: 'text/html,application/xhtml+xml' };
  const answer = failedAnswer(new Request('https://app.example/api/auth/callback/google?code=x', { headers }), new Error('no database'));
  expect(answer.headers.get('content-type')).toBe('text/html; charset=utf-8');
  // A read of the app itself gets the words as data.
  const read = failedAnswer(new Request('https://app.example/api/rules', { headers: { accept: '*/*' } }), new Error('no database'));
  expect(read.headers.get('content-type')).toContain('application/json');
});
