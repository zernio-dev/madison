import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { createTracking, REGION_PATH, wayOf } from '../lib/tracking.ts';

const SITE = 'madison.sh';
const LINKS = { appUrl: 'https://app.madison.sh', githubUrl: 'https://github.com/zernio-dev/madison' };
/** A yes is for the measuring only: it does not name personal ads, which the box does not ask for. */
const YES = { ad_storage: 'granted', ad_user_data: 'granted', analytics_storage: 'granted' };
const NO = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' };

const storage = (closed) => {
  const kept = new Map();
  const use = (work) => {
    if (closed) throw new Error('The browser gives no storage.');
    return work();
  };
  return {
    kept,
    getItem: (key) => use(() => kept.get(key) ?? null),
    setItem: (key, value) => use(() => void kept.set(key, value)),
    removeItem: (key) => use(() => void kept.delete(key)),
  };
};

/** A browser with nothing in it. `scripts` has each script that the page loads: none of them runs, so nothing goes out. */
const browser = ({ host = 'madison.sh', protocol = 'https:', closed = false, region = 'ask' } = {}) => {
  const jar = new Map();
  /** The domain of a cookie, for a test where it matters. */
  const domains = new Map();
  const written = [];
  const scripts = [];
  const tags = [];
  const asked = [];
  let ids = 0;
  const document = {
    get cookie() {
      return [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
    },
    set cookie(line) {
      written.push(line);
      const [name, value] = line.split(';')[0].split('=');
      const domain = line.match(/domain=([^;]+)/)?.[1] ?? '';
      if (!line.includes('max-age=0')) jar.set(name, value);
      // A cookie of a domain goes away only with the same domain.
      else if (!domains.has(name) || domains.get(name) === domain) jar.delete(name);
    },
    createElement: () => ({}),
    head: {
      append: (script) => {
        scripts.push(script.src);
        tags.push(script);
      },
    },
  };
  const localStorage = storage(closed);
  const sessionStorage = storage(closed);
  const get = async (url, options) => {
    asked.push({ url, options });
    return typeof region === 'function' ? region() : new Response(`${region}\n`);
  };
  /** One load of the page: the storage and the cookies stay, the window is new. */
  const load = () => {
    const win = {
      location: { hostname: host, protocol },
      crypto: { randomUUID: () => `id-${++ids}` },
      document,
      localStorage,
      sessionStorage,
    };
    return { win, tracking: createTracking({ win, siteKey: 'zs_test', get }), calls: () => (win.zernio?.q ?? []).map((call) => [...call]) };
  };
  /** The script of the newest page is there. The page's queue stays, so that a test sees the calls. */
  const arrive = (page, real = true) => {
    page.win.__zernioTracker = real;
    tags.at(-1).onload();
  };
  return { load, arrive, jar, domains, written, scripts, asked, localStorage, sessionStorage };
};
/** The ways of the "Get started" calls that the tag got. */
const leads = (page) => page.calls().flatMap(([call, name, details]) => (call === 'track' && name === 'Lead' ? [details.items[0].id] : []));

const nothingKept = ({ jar, scripts, localStorage, sessionStorage }) => {
  assert.equal(scripts.length, 0);
  assert.equal(jar.size, 0);
  assert.equal(localStorage.kept.size, 0);
  assert.equal(sessionStorage.kept.size, 0);
};

test('where the visitor chooses first, nothing loads and nothing is kept before the answer', async () => {
  const visitor = browser();
  const page = visitor.load();
  assert.equal(await page.tracking.start(), true);
  page.tracking.getStarted('cloud');
  assert.equal(page.win.zernio, undefined);
  nothingKept(visitor);
  assert.equal(visitor.asked[0].url, REGION_PATH);
  assert.equal(visitor.asked[0].options.credentials, 'omit');
});

test('an answer that is not a clear "open" asks', async () => {
  const answers = [
    () => new Response('not found', { status: 404 }),
    () => new Response('open', { status: 500 }),
    () => new Response('<!doctype html>open'),
    () => new Response(''),
    () => Promise.reject(new Error('offline')),
  ];
  for (const region of answers) {
    const visitor = browser({ region });
    assert.equal(await visitor.load().tracking.start(), true);
    nothingKept(visitor);
  }
});

test('a yes loads the tag once, with the consent, and stays for the next page', async () => {
  const visitor = browser();
  const page = visitor.load();
  await page.tracking.start();
  page.tracking.choose('yes');
  page.tracking.choose('yes');
  assert.deepEqual(visitor.scripts, ['https://edge.zernio-edge.com/z.js?s=zs_test']);
  assert.deepEqual(page.calls()[0], ['consent', YES]);
  assert.match(
    visitor.written.find((line) => line.startsWith('madison_ads=')),
    /^madison_ads=yes; path=\/; max-age=31536000; SameSite=Lax; domain=madison\.sh; Secure$/,
  );

  const next = visitor.load();
  assert.equal(await next.tracking.start(), false);
  assert.equal(visitor.asked.length, 1);
  assert.equal(visitor.scripts.length, 2);
  assert.deepEqual(next.calls(), [['consent', YES]]);
});

test('a no loads nothing, sets no cookie and stays for the next page', async () => {
  const visitor = browser();
  const page = visitor.load();
  await page.tracking.start();
  page.tracking.choose('no');
  assert.equal(visitor.jar.size, 0);
  const next = visitor.load();
  assert.equal(await next.tracking.start(), false);
  next.tracking.getStarted('github');
  assert.equal(visitor.scripts.length, 0);
  assert.equal(visitor.sessionStorage.kept.size, 0);
  assert.equal(visitor.asked.length, 1);
});

test('a yes that becomes a no tells the tag, and takes the cookies and the visit away', async () => {
  const visitor = browser();
  const page = visitor.load();
  await page.tracking.start();
  page.tracking.choose('yes');
  visitor.arrive(page);
  page.tracking.getStarted('cloud');
  visitor.jar.set('_zid', 'visitor');
  page.tracking.choose('no');
  page.tracking.getStarted('github');
  assert.deepEqual(page.calls().at(-1), ['consent', NO]);
  assert.equal(visitor.jar.size, 0);
  assert.equal(visitor.sessionStorage.kept.size, 0);
  page.tracking.choose('yes');
  assert.deepEqual(page.calls().at(-1), ['consent', YES]);
  assert.equal(visitor.scripts.length, 1);
  assert.equal(visitor.localStorage.kept.size, 0);
});

test('where nobody has to choose, the tag loads with no word of the visitor, and a no still stops it', async () => {
  const visitor = browser({ region: 'open' });
  const page = visitor.load();
  assert.equal(await page.tracking.start(), false);
  assert.equal(visitor.scripts.length, 1);
  assert.deepEqual(page.calls(), []);
  assert.equal(visitor.jar.size, 0);
  page.tracking.choose('no');
  assert.deepEqual(page.calls(), [['consent', NO]]);
  assert.equal(await visitor.load().tracking.start(), false);
  assert.equal(visitor.scripts.length, 1);
});

test('a choice in the footer while the country is asked is the one that counts', async () => {
  let answer;
  const visitor = browser({ region: () => new Promise((resolve) => (answer = resolve)) });
  const page = visitor.load();
  const started = page.tracking.start();
  page.tracking.choose('no');
  answer(new Response('open'));
  assert.equal(await started, false);
  assert.equal(visitor.scripts.length, 0);
});

test('"Get started" counts once for a visit, with the way that came first', async () => {
  const visitor = browser({ region: 'open' });
  const page = visitor.load();
  await page.tracking.start();
  visitor.arrive(page);
  assert.equal(page.win.zernio.pageViewEventId, 'id-1-visit');
  page.tracking.getStarted('install');
  page.tracking.getStarted('cloud');
  const again = visitor.load();
  await again.tracking.start();
  visitor.arrive(again);
  again.tracking.getStarted('github');
  assert.deepEqual(page.calls(), [['track', 'Lead', { eventId: 'id-1-start', items: [{ id: 'install', name: 'Install command' }] }]]);
  assert.deepEqual(again.calls(), []);
  assert.equal(again.win.zernio.pageViewEventId, 'id-1-visit');
});

test('a browser that gives no storage breaks nothing', async () => {
  const visitor = browser({ closed: true });
  const page = visitor.load();
  assert.equal(await page.tracking.start(), true);
  page.tracking.choose('no');
  assert.equal(visitor.scripts.length, 0);
  page.tracking.choose('yes');
  visitor.arrive(page);
  page.tracking.getStarted('cloud');
  page.tracking.getStarted('install');
  assert.deepEqual(leads(page), ['cloud']);
});

test('a no in the footer counts also when the browser gives no storage and the country comes later', async () => {
  let answer;
  const visitor = browser({ closed: true, region: () => new Promise((resolve) => (answer = resolve)) });
  const page = visitor.load();
  const started = page.tracking.start();
  page.tracking.choose('no');
  answer(new Response('open'));
  assert.equal(await started, false);
  assert.equal(visitor.scripts.length, 0);
});

test('a no, and a question with no answer yet, take away what the tag kept on an earlier visit', async () => {
  const old = ['_zid', '_zclk', '_zutm', '_zs', '_zst', '_zq'];
  const visitor = browser();
  const fill = () => {
    for (const key of old) visitor.localStorage.kept.set(key, 'old');
    visitor.jar.set('_zid', 'old');
  };
  fill();
  const page = visitor.load();
  assert.equal(await page.tracking.start(), true);
  nothingKept(visitor);
  fill();
  page.tracking.choose('no');
  assert.equal(visitor.jar.size, 0);
  assert.deepEqual([...visitor.localStorage.kept.keys()], ['madison-ads-declined']);
  fill();
  await visitor.load().tracking.start();
  assert.equal(visitor.jar.size, 0);
  assert.deepEqual([...visitor.localStorage.kept.keys()], ['madison-ads-declined']);
});

test('a "Get started" that leaves the page before the tag runs is sent by the next page, once', async () => {
  const visitor = browser({ region: 'open' });
  const page = visitor.load();
  await page.tracking.start();
  page.tracking.getStarted('cloud');
  assert.deepEqual(leads(page), []);
  const next = visitor.load();
  await next.tracking.start();
  next.tracking.getStarted('github');
  visitor.arrive(next);
  next.tracking.getStarted('github');
  assert.deepEqual(leads(next), ['cloud']);
  const last = visitor.load();
  await last.tracking.start();
  visitor.arrive(last);
  last.tracking.getStarted('install');
  assert.deepEqual(leads(last), []);
});

test('a "Get started" before the choice counts after a yes, and not after a no', async () => {
  for (const [answers, counted] of [
    [['yes'], ['install']],
    [['no', 'yes'], []],
  ]) {
    const visitor = browser();
    const page = visitor.load();
    await page.tracking.start();
    page.tracking.getStarted('install');
    nothingKept(visitor);
    for (const answer of answers) page.tracking.choose(answer);
    visitor.arrive(page);
    assert.deepEqual(leads(page), counted);
  }
});

test('a no in another tab stops "Get started" in this one', async () => {
  const visitor = browser();
  const page = visitor.load();
  await page.tracking.start();
  page.tracking.choose('yes');
  visitor.arrive(page);
  visitor.load().tracking.choose('no');
  page.tracking.getStarted('cloud');
  assert.deepEqual(leads(page), []);
});

test('a no in another tab stops a tag that is still loading here, and tells it', async () => {
  const visitor = browser();
  const page = visitor.load();
  await page.tracking.start();
  page.tracking.choose('yes');
  page.tracking.getStarted('cloud');
  visitor.load().tracking.choose('no');
  visitor.arrive(page);
  assert.deepEqual(leads(page), []);
  assert.equal(page.tracking.sync(), true);
  assert.equal(page.tracking.sync(), false);
  assert.deepEqual(page.calls().at(-1), ['consent', NO]);
  assert.equal(visitor.jar.size, 0);
  assert.equal(visitor.sessionStorage.kept.size, 0);
});

test('a yes in another tab counts here, with the box open and while the country is asked', async () => {
  const visitor = browser();
  const page = visitor.load();
  assert.equal(await page.tracking.start(), true);
  visitor.load().tracking.choose('yes');
  assert.equal(page.tracking.sync(), true);
  visitor.arrive(page);
  page.tracking.getStarted('install');
  assert.deepEqual(leads(page), ['install']);

  let answer;
  const slow = browser({ region: () => new Promise((resolve) => (answer = resolve)) });
  const waiting = slow.load();
  const started = waiting.tracking.start();
  slow.load().tracking.choose('yes');
  answer(new Response('ask'));
  assert.equal(await started, false);
  assert.deepEqual(waiting.calls(), [['consent', YES]]);
});

test('a no while the script is on its way keeps the tag from starting, and a yes after it starts the tag', async () => {
  for (const arrives of ['before the second yes', 'after the second yes']) {
    const visitor = browser();
    const page = visitor.load();
    await page.tracking.start();
    page.tracking.choose('yes');
    page.tracking.choose('no');
    // The tag does not start where this is true, so it sends no page visit.
    assert.equal(page.win.__zernioTracker, true);
    if (arrives === 'before the second yes') visitor.arrive(page);
    page.tracking.getStarted('github');
    assert.deepEqual(leads(page), []);
    assert.equal(visitor.jar.size, 0);
    page.tracking.choose('yes');
    assert.equal(page.win.__zernioTracker, false, arrives);
    // The tag must not read the no again, because it would forget the ad click. The page visit has the id that the visit keeps.
    assert.deepEqual(page.calls(), [['consent', YES]], arrives);
    assert.equal(page.win.zernio.pageViewEventId, `${visitor.sessionStorage.kept.get('madison-visit')}-visit`);
    assert.equal(visitor.scripts.length, arrives === 'before the second yes' ? 2 : 1);
    visitor.arrive(page);
    page.tracking.getStarted('install');
    assert.deepEqual(leads(page), ['install']);
  }
});

test('a no and a yes after the script came do not start a second tag: the running one forgot the ad click, and that stays so', async () => {
  const visitor = browser();
  const page = visitor.load();
  await page.tracking.start();
  page.tracking.choose('yes');
  visitor.arrive(page);
  page.tracking.choose('no');
  page.tracking.choose('yes');
  assert.deepEqual(page.calls(), [
    ['consent', YES],
    ['consent', NO],
    ['consent', YES],
  ]);
  assert.equal(page.win.__zernioTracker, true);
  assert.equal(visitor.scripts.length, 1);
});

test('a script that does nothing does not use up "Get started"', async () => {
  const visitor = browser({ region: 'open' });
  const page = visitor.load();
  await page.tracking.start();
  visitor.arrive(page, false);
  page.tracking.getStarted('cloud');
  assert.deepEqual(leads(page), []);
  const next = visitor.load();
  await next.tracking.start();
  visitor.arrive(next);
  assert.deepEqual(leads(next), ['cloud']);
});

test('a no removes the cookie of the tag from the domain that the tag gave it', () => {
  const visitor = browser({ host: 'www.ads.example.com' });
  visitor.jar.set('_zid', 'old');
  visitor.domains.set('_zid', 'example.com');
  visitor.load().tracking.choose('no');
  assert.equal(visitor.jar.size, 0);
});

test('a yes, a no and a yes again in one page count one "Get started"', async () => {
  const visitor = browser();
  const page = visitor.load();
  await page.tracking.start();
  page.tracking.choose('yes');
  visitor.arrive(page);
  page.tracking.getStarted('install');
  page.tracking.choose('no');
  page.tracking.choose('yes');
  page.tracking.getStarted('cloud');
  assert.deepEqual(leads(page), ['install']);
});

test('the cookie has a domain only on madison.sh', async () => {
  for (const [host, protocol, end] of [
    ['www.madison.sh', 'https:', '; domain=madison.sh; Secure'],
    ['localhost', 'http:', ''],
    [`not${SITE}`, 'https:', '; Secure'],
  ]) {
    const visitor = browser({ host, protocol });
    visitor.load().tracking.choose('yes');
    assert.ok(visitor.written[0].endsWith(`SameSite=Lax${end}`), visitor.written[0]);
  }
});

test('a link is a way to get started only when it goes to the app or to the code', () => {
  const ways = {
    [`${LINKS.appUrl}/?start=zernio`]: 'cloud',
    'https://app.madison.sh': 'cloud',
    'https://github.com/zernio-dev/madison': 'github',
    'https://github.com/zernio-dev/madison/blob/main/docs/user/self-hosting.md': 'github',
    'https://github.com/zernio-dev/madison-other': null,
    [`${LINKS.appUrl}.example.com/`]: null,
    'https://zernio.com/privacy-policy': null,
  };
  for (const [href, way] of Object.entries(ways)) assert.equal(wayOf(href, LINKS), way, href);
});

/** The rules of vercel.json, read as Vercel reads them: the first one that fits, with the whole header. */
const regionFor = (country) => {
  const { rewrites } = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  const rule = rewrites.find(
    ({ source, has = [] }) =>
      source === REGION_PATH && has.every(({ value }) => country !== undefined && new RegExp(`^${value}$`).test(country)),
  );
  return readFileSync(new URL(`../public${rule.destination}`, import.meta.url), 'utf8').trim();
};

test('the EEA, the UK, Switzerland and an unknown country ask, and the others do not', () => {
  const eea = 'AT BE BG HR CY CZ DK EE FI FR DE GR HU IS IE IT LV LI LT LU MT NL NO PL PT RO SK SI ES SE'.split(' ');
  assert.equal(eea.length, 30);
  for (const country of [...eea, 'GB', 'CH', 'RE', 'EU', 'XX', 'T1', '', 'us', undefined]) assert.equal(regionFor(country), 'ask', country);
  for (const country of ['US', 'CA', 'BR', 'IN', 'JP', 'AU', 'TR', 'UA', 'RS']) assert.equal(regionFor(country), 'open', country);
});
