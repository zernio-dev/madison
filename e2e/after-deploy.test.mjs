// openAfterDeploy (lib/after-deploy.ts) with a page of its own, no browser: `node --test e2e/after-deploy.test.mjs`.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { NEXT_ERROR, openAfterDeploy } from './lib/after-deploy.ts';

/** `loads`: what each load shows, the last one for ever. `files`: the answers of each load, [status or error, type, address]. */
function browser(loads, files = []) {
  let time = 0;
  let load = -1;
  const on = { response: [], requestfailed: [] };
  const shows = () => loads[Math.min(load, loads.length - 1)];
  const page = {
    on: (name, run) => on[name].push(run),
    goto: async () => {
      load += 1;
      for (const [what, type, url] of files[load] ?? []) {
        const request = { resourceType: () => type, url: () => url, failure: () => ({ errorText: what }) };
        if (typeof what === 'number') for (const run of on.response) run({ status: () => what, url: () => url, request: () => request });
        else for (const run of on.requestfailed) run(request);
      }
    },
    getByText: (words) => ({ first: () => ({ isVisible: async () => words === NEXT_ERROR && shows() === 'error' }) }),
    waitForTimeout: async (ms) => {
      time += ms;
    },
  };
  const said = [];
  const open = () => openAfterDeploy(page, '/', async () => shows() === 'ready', { now: () => time, say: (line) => said.push(line) });
  return { open, said, loads: () => load + 1, time: () => time };
}
const SCRIPT = 'https://app.example/_next/static/a.js?v=secret';

test('a page that comes is loaded once, and the log says nothing', async () => {
  const b = browser(['ready'], [[[200, 'script', SCRIPT]]]);
  await b.open();
  assert.deepEqual([b.loads(), b.said], [1, []]);
});

test('the error page of Next is loaded again until the page comes, and the log says it with the files', async () => {
  const b = browser(['error', 'error', 'ready'], [[[404, 'script', SCRIPT]]]);
  await b.open();
  assert.equal(b.loads(), 3);
  assert.deepEqual(b.said, [
    '::warning::After the deploy the app showed the error page of Next for up to 10 s, loaded again 2 times. Files that did not load: 404 /_next/static/a.js (1).',
  ]);
});

test('an error page that stays is a red check after a minute, with no end that hides it', async () => {
  const b = browser(['error']);
  await assert.rejects(b.open(), /the error page of Next stayed for 60 s, loaded again 12 times\./);
  assert.deepEqual(b.said, []);
});

test('any other fault is not loaded again: the checks after it name it', async () => {
  const b = browser(['nothing']);
  await b.open();
  assert.deepEqual([b.loads(), b.said, b.time()], [1, [], 30_000]);
});

test('a page that repairs itself still leaves a line, and only files of the page count', async () => {
  const b = browser(
    ['ready'],
    [
      [
        ['net::ERR_FAILED', 'stylesheet', 'https://app.example/a.css'],
        ['net::ERR_ABORTED', 'script', 'https://app.example/b.js'],
        [401, 'fetch', 'https://app.example/api/me'],
      ],
    ],
  );
  await b.open();
  assert.deepEqual(b.said, [
    '::warning::After the deploy the page came, but not all of it. Files that did not load: net::ERR_FAILED /a.css (1).',
  ]);
});
