import assert from 'node:assert/strict';
import { test } from 'node:test';

import { freshStars, githubStars, shortCount } from '../lib/stars.ts';

const storage = () => {
  const kept = new Map();
  return { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value) };
};
/** GitHub with one answer. `asked` has each question. */
const github = (answer) => {
  const asked = [];
  const get = async (url, options) => {
    asked.push({ url, options });
    return typeof answer === 'function' ? answer(options) : answer;
  };
  return { asked, get };
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

test('it gives the number of GitHub, asked without a cookie', async () => {
  const { asked, get } = github(json({ stargazers_count: 1234 }));
  assert.equal(await githubStars(storage(), get), 1234);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].url, 'https://api.github.com/repos/zernio-dev/madison');
  assert.equal(asked[0].options.credentials, 'omit');
  assert.equal(asked[0].options.headers, undefined);
});

test('a second page of the visit does not ask again, with a number and without one', async () => {
  for (const [answer, count] of [
    [json({ stargazers_count: 47 }), 47],
    [json({ message: 'rate limit' }, 403), null],
  ]) {
    const visit = storage();
    const { asked, get } = github(answer);
    assert.equal(await githubStars(visit, get), count);
    assert.equal(await githubStars(visit, get), count);
    assert.equal(asked.length, 1);
  }
});

test('no number for a refusal, a wrong shape, zero, or no JSON', async () => {
  const wrong = [
    json({ message: 'rate limit' }, 403),
    json({ stargazers_count: 47 }, 500),
    json({}),
    json(null),
    json([]),
    json({ stargazers_count: '47' }),
    json({ stargazers_count: 4.5 }),
    json({ stargazers_count: -1 }),
    json({ stargazers_count: 0 }),
    new Response('<html>'),
  ];
  for (const answer of wrong) assert.equal(await githubStars(storage(), github(answer).get), null);
});

test('no number when no answer comes: the network fails, or the time is over', async (t) => {
  const down = github(() => Promise.reject(new TypeError('Failed to fetch')));
  assert.equal(await githubStars(storage(), down.get), null);

  const limit = t.mock.method(AbortSignal, 'timeout', (ms) => {
    assert.ok(ms > 0 && ms <= 5000);
    return AbortSignal.abort(new DOMException('The time is over', 'TimeoutError'));
  });
  let given;
  const slow = github(({ signal }) => {
    given = signal;
    return new Promise((_, reject) => (signal?.aborted ? reject(signal.reason) : undefined));
  });
  assert.equal(await githubStars(storage(), slow.get), null);
  assert.equal(limit.mock.callCount(), 1);
  assert.ok(given?.aborted);
});

test('a browser without a storage, or with a closed one, still gets the number', async () => {
  const closed = () => {
    throw new DOMException('closed', 'SecurityError');
  };
  for (const visit of [null, { getItem: closed, setItem: closed }, { getItem: () => null, setItem: closed }]) {
    assert.equal(await githubStars(visit, github(json({ stargazers_count: 47 })).get), 47);
  }
});

test('the short form from 1,000 never says more than there are', () => {
  const short = {
    1: '1',
    47: '47',
    999: '999',
    1000: '1k',
    1234: '1.2k',
    1999: '1.9k',
    9999: '9.9k',
    10000: '10k',
    12345: '12k',
    99999: '99k',
  };
  for (const [count, words] of Object.entries(short)) assert.equal(shortCount(Number(count)), words);
});

test('an open page asks again, keeps a new number for the next page, and keeps the old one on a refusal', async () => {
  const visit = storage();
  assert.equal(await githubStars(visit, github(json({ stargazers_count: 47 })).get), 47);
  const fresh = github(json({ stargazers_count: 48 }));
  assert.equal(await freshStars(visit, fresh.get), 48);
  assert.equal(fresh.asked.length, 1);
  assert.equal(await githubStars(visit, github(json({})).get), 48);
  assert.equal(await freshStars(visit, github(json({ message: 'rate limit' }, 403)).get), null);
  assert.equal(await githubStars(visit, github(json({})).get), 48);
});
