import { expect, it } from 'vitest';

import { failedRequest } from './failed-request';

const page = (status: number) => new Response('<h1>502 Bad Gateway</h1> upstream 10.0.0.7', { status });

it("gives the route's own words, with the field and the details that it names", async () => {
  const response = Response.json({ error: 'Give the rule a name.', param: 'name', details: { at: 1 } }, { status: 400 });
  expect(await failedRequest(response)).toEqual({ message: 'Give the rule a name.', param: 'name', details: { at: 1 } });
});

it('never gives the bare status or the page of a proxy', async () => {
  for (const status of [400, 401, 403, 404, 413, 418, 429, 500, 502, 503, 504]) {
    const { message } = await failedRequest(page(status));
    expect(message).not.toMatch(/\d|<|Gateway|undefined/);
    expect(message).toMatch(/^[A-Z].*\.$/);
  }
});

it('takes no words that are not text', async () => {
  for (const error of [{ code: 'x' }, 7, null, '', '  ']) {
    const { message, param } = await failedRequest(Response.json({ error, param: { a: 1 } }, { status: 502 }), {
      fallback: 'The note was not saved.',
    });
    expect([message, param]).toEqual(['The note was not saved.', null]);
  }
});

it('says that a change may still be done when nothing says how it ended', async () => {
  expect((await failedRequest(page(504), { writes: true })).message).toContain('It may still be done: look before you try again.');
  expect((await failedRequest(new Response('', { status: 200 }), { writes: true })).message).toContain('It may still be done');
  expect((await failedRequest(page(504))).message).toBe('Madison does not answer right now. Try again in a minute.');
});

it("says a limit's moment in the person's own time", async () => {
  const { message } = await failedRequest(Response.json({ error: 'You can go on at 2020-01-01 00:00 UTC.' }, { status: 429 }));
  expect(message).toMatch(/^You can go on on .+ at \d{2}:\d{2}\.$/);
});
