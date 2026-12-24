// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { LOAD_AGAIN_SCRIPT, PAGE_BROKE, PAGE_OPENED } from '@/libs/missing-file';

const FILE = '/_next/static/chunks/a.js';
const reload = vi.fn();
const stop = vi.fn();
const store = new Map<string, string>();
const sessionStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
};
const ANSWER = { status: 200, arrayBuffer: () => Promise.resolve() };
let answers: () => Promise<unknown>;
const asked = vi.fn();
let listeners: [string, EventListener, unknown][] = [];

function close() {
  for (const [type, listener, options] of listeners.splice(0)) window.removeEventListener(type, listener, options as boolean);
}

/** Opens a page of this tab: the script runs as in the head. */
function open(storage: unknown = sessionStorage) {
  close();
  const listen = (type: string, listener: EventListener, options?: unknown) => {
    listeners.push([type, listener, options]);
    window.addEventListener(type, listener, options as boolean);
  };
  const location = { href: 'https://madison.example/', origin: 'https://madison.example', reload };
  // The script names these as globals.
  new Function('sessionStorage', 'location', 'addEventListener', 'fetch', LOAD_AGAIN_SCRIPT)(
    storage,
    location,
    listen,
    (...call: unknown[]) => {
      asked(...call);
      return answers();
    },
  );
}

/** A file of the page does not load. */
function fails(file = `https://madison.example${FILE}`, tag: 'script' | 'link' | 'img' = 'script') {
  const element = document.createElement(tag);
  element.setAttribute(tag === 'link' ? 'href' : 'src', file);
  if (tag === 'link') element.setAttribute('rel', 'modulepreload');
  document.body.append(element);
  element.dispatchEvent(new Event('error'));
  element.remove();
}

/** A click or a key of a person: an event that a script makes is not trusted. */
function person(type: string) {
  for (const [name, listener] of listeners) if (name === type) listener({ isTrusted: true, target: document.body } as unknown as Event);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  reload.mockReset();
  stop.mockReset();
  vi.stubGlobal('stop', stop);
  asked.mockReset();
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  store.clear();
  answers = () => Promise.resolve(ANSWER);
});
afterEach(() => {
  close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test.each(['script', 'link'] as const)('a missing %s loads the page again after a second', async (tag) => {
  open();
  fails(undefined, tag);
  await vi.advanceTimersByTimeAsync(999);
  expect(reload).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(reload).toHaveBeenCalledOnce();
});

test('three tries after 1, 4 and 12 seconds, then none; 30 minutes later the tab has forgotten them', async () => {
  for (const [index, wait] of [1000, 4000, 12_000].entries()) {
    open();
    fails();
    fails();
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(reload).toHaveBeenCalledTimes(index);
    await vi.advanceTimersByTimeAsync(1);
    expect(reload).toHaveBeenCalledTimes(index + 1);
  }
  open();
  fails();
  await vi.advanceTimersByTimeAsync(30 * 60_000 - 1);
  expect(reload).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(1);
  open();
  fails();
  await vi.advanceTimersByTimeAsync(1000);
  expect(reload).toHaveBeenCalledTimes(4);
});

test.each([40, 299])('a file that fails after %i seconds each time gives three tries and no more', async (seconds) => {
  answers = () => new Promise((resolve) => setTimeout(() => resolve(ANSWER), 9000));
  for (let load = 0; load < 20; load++) {
    open();
    await vi.advanceTimersByTimeAsync(seconds * 1000);
    fails();
    await vi.advanceTimersByTimeAsync(12_000 + 9000);
    if (reload.mock.calls.length <= load) break;
    // A new load that opens well does not forget the tries.
    open();
    window.dispatchEvent(new Event(PAGE_OPENED));
  }
  expect(reload).toHaveBeenCalledTimes(3);
});

test.each([429, 502, 503])('an app that answers %i is not there yet: the page stays', async (status) => {
  answers = () => Promise.resolve({ ...ANSWER, status });
  open();
  fails();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(asked).toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
});

test('a file that is still missing (404) does not stop the new load', async () => {
  answers = () => Promise.resolve({ ...ANSWER, status: 404 });
  open();
  fails();
  await vi.advanceTimersByTimeAsync(1000);
  expect(reload).toHaveBeenCalledOnce();
});

test.each(['input', 'textarea'] as const)('a filled %s keeps the page, also when no key and no click filled it', async (tag) => {
  const field = document.body.appendChild(document.createElement(tag));
  open();
  fails();
  await vi.advanceTimersByTimeAsync(500);
  field.value = 'from a password manager';
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reload).not.toHaveBeenCalled();
});

test('a box that is ticked now keeps the page', async () => {
  const box = document.body.appendChild(document.createElement('input'));
  box.type = 'checkbox';
  open();
  fails();
  box.checked = true;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reload).not.toHaveBeenCalled();
});

test('fields that hold what the page itself put in them do not keep it', async () => {
  const form = document.body.appendChild(document.createElement('form'));
  form.innerHTML = '<input value="a"><input type="hidden" value="b"><input type="checkbox" checked><textarea>c</textarea>';
  open();
  fails();
  await vi.advanceTimersByTimeAsync(1000);
  expect(reload).toHaveBeenCalledOnce();
});

test('an answer after ten seconds loads nothing again', async () => {
  answers = () => new Promise((resolve) => setTimeout(() => resolve(ANSWER), 10_001));
  open();
  fails();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reload).not.toHaveBeenCalled();
});

test.each(['click', 'pointerdown', 'keydown', 'input', 'drop'])('a %s of the person keeps the page, also while it waits', async (type) => {
  open();
  person(type);
  fails();
  await vi.advanceTimersByTimeAsync(60_000);
  open();
  fails();
  await vi.advanceTimersByTimeAsync(500);
  person(type);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reload).not.toHaveBeenCalled();
});

test('a click while the app is asked keeps the page', async () => {
  let answer = (_: unknown) => {};
  answers = () => new Promise((resolve) => (answer = resolve));
  open();
  fails();
  await vi.advanceTimersByTimeAsync(1000);
  person('click');
  answer(ANSWER);
  await vi.advanceTimersByTimeAsync(0);
  expect(reload).not.toHaveBeenCalled();
});

test('a click after the new load began stops it, once; without a click nothing is stopped', async () => {
  open();
  fails();
  await vi.advanceTimersByTimeAsync(1000);
  expect(reload).toHaveBeenCalledOnce();
  expect(stop).not.toHaveBeenCalled();
  person('click');
  expect(stop).toHaveBeenCalledOnce();
  // The page stays: a stop would now cut the requests of the person's own work.
  person('click');
  person('keydown');
  expect(stop).toHaveBeenCalledOnce();
});

test('a click in a frame, such as Turnstile, keeps the page', async () => {
  open();
  fails();
  const frame = document.body.appendChild(document.createElement('iframe'));
  frame.focus();
  window.dispatchEvent(new Event('blur'));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reload).not.toHaveBeenCalled();
  frame.remove();
});

test('a page that opens well while a new load waits stays', async () => {
  open();
  fails();
  await vi.advanceTimersByTimeAsync(500);
  window.dispatchEvent(new Event(PAGE_OPENED));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reload).not.toHaveBeenCalled();
});

test('a script that failed before this script ran is in the list of the browser', async () => {
  const entry = (name: string, responseStatus: number) => ({ name, responseStatus }) as unknown as PerformanceEntry;
  const list = vi
    .spyOn(performance, 'getEntriesByType')
    .mockReturnValue([
      entry(`https://madison.example${FILE}`, 200),
      entry('https://madison.example/_next/static/media/a.woff2', 404),
      entry(`https://chat.example${FILE}`, 404),
    ]);
  open();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reload).not.toHaveBeenCalled();
  list.mockReturnValue([entry(`https://madison.example${FILE}`, 404)]);
  open();
  await vi.advanceTimersByTimeAsync(1000);
  expect(reload).toHaveBeenCalledOnce();
});

const STYLE = 'https://madison.example/_next/static/css/a.css';
const styles = () => document.head.querySelectorAll('link').length;

test('a missing style file is put in again in its place, three times at most, and the page stays, also after a click', async () => {
  document.head.innerHTML = `<link rel="stylesheet" href="${STYLE}"><style></style>`;
  open();
  window.dispatchEvent(new Event(PAGE_OPENED));
  person('click');
  for (const [index, wait] of [1000, 4000, 12_000, 60_000].entries()) {
    const link = [...document.head.querySelectorAll('link')].at(-1)!;
    link.dispatchEvent(new Event('error'));
    link.dispatchEvent(new Event('error'));
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(styles()).toBe(Math.min(index + 1, 4));
    await vi.advanceTimersByTimeAsync(1);
    expect(styles()).toBe(Math.min(index + 2, 4));
  }
  expect(document.head.lastElementChild!.tagName).toBe('STYLE');
  expect(asked.mock.calls).toEqual([1, 2, 3].map(() => [STYLE, { cache: 'no-cache' }]));
  expect(reload).not.toHaveBeenCalled();
});

test('a style file that a busy app refuses gets its other tries', async () => {
  answers = () => Promise.resolve({ ...ANSWER, status: 503 });
  document.head.innerHTML = `<link rel="stylesheet" href="${STYLE}">`;
  open();
  document.head.querySelector('link')!.dispatchEvent(new Event('error'));
  await vi.advanceTimersByTimeAsync(1000);
  expect(styles()).toBe(2);
});

test('a style file that failed before this script ran is put in again when the page has loaded; one of another host is not', async () => {
  document.head.innerHTML = `<link rel="stylesheet" href="${STYLE}"><link rel="stylesheet" href="https://chat.example/_next/static/a.css">`;
  open();
  window.dispatchEvent(new Event('load'));
  await vi.advanceTimersByTimeAsync(60_000);
  expect([...document.head.querySelectorAll('link')].map((link) => link.href)).toEqual([
    STYLE,
    STYLE,
    'https://chat.example/_next/static/a.css',
  ]);
});

test('a page that opened well stays', async () => {
  open();
  window.dispatchEvent(new Event(PAGE_OPENED));
  fails();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reload).not.toHaveBeenCalled();
});

test.each([
  ['a script of another host', `https://challenges.example${FILE}`, 'script'],
  ['a file that is no build file', 'https://madison.example/api/thing.js', 'script'],
  ['a picture', `https://madison.example${FILE}`, 'img'],
] as const)('%s never loads the page again', async (_, file, tag) => {
  open();
  fails(file, tag);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reload).not.toHaveBeenCalled();
});

test('no network, or a tab that cannot remember: the page stays', async () => {
  answers = () => Promise.reject(new TypeError('Failed to fetch'));
  open();
  fails();
  await vi.advanceTimersByTimeAsync(60_000);
  answers = () => Promise.resolve(ANSWER);
  const refuses = () => {
    throw new Error('denied');
  };
  open({ getItem: refuses, setItem: refuses });
  fails();
  open({ getItem: () => null, setItem: refuses });
  fails();
  open({ getItem: () => null, setItem: () => {} });
  fails();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reload).not.toHaveBeenCalled();
});

const IMPORT_FAILED = `Failed to fetch dynamically imported module: https://madison.example${FILE}`;

test.each([
  ['Chrome', `Uncaught TypeError: ${IMPORT_FAILED}`],
  ['Firefox', `TypeError: error loading dynamically imported module: https://madison.example${FILE}`],
  ['Safari', 'TypeError: Importing a module script failed.'],
])('a failed import that reaches the window in %s loads the page again', async (_, message) => {
  open();
  window.dispatchEvent(new ErrorEvent('error', { message }));
  await vi.advanceTimersByTimeAsync(1000);
  expect(reload).toHaveBeenCalledOnce();
});

test.each([
  ['another error of the app', 'Uncaught TypeError: x is not a function'],
  ['a failed import of another host', 'Failed to fetch dynamically imported module: https://chat.example/_next/static/chunks/a.js'],
])('%s never loads the page again', async (_, message) => {
  open();
  window.dispatchEvent(new ErrorEvent('error', { message }));
  window.dispatchEvent(new CustomEvent(PAGE_BROKE, { detail: message }));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reload).not.toHaveBeenCalled();
});

test("Madison's error page in the place of an open page loads it again, but not after a click", async () => {
  open();
  window.dispatchEvent(new Event(PAGE_OPENED));
  window.dispatchEvent(new CustomEvent(PAGE_BROKE, { detail: IMPORT_FAILED }));
  await vi.advanceTimersByTimeAsync(1000);
  expect(reload).toHaveBeenCalledOnce();
  open();
  person('click');
  window.dispatchEvent(new CustomEvent(PAGE_BROKE, { detail: IMPORT_FAILED }));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reload).toHaveBeenCalledOnce();
});

test('it asks for the files of the page past the cache first, and for no other file', async () => {
  document.head.innerHTML = `
    <link rel="stylesheet" href="https://madison.example/_next/static/css/a.css">
    <link rel="modulepreload" href="https://madison.example/_next/static/chunks/b.js">
    <link rel="preload" as="font" href="https://madison.example/_next/static/media/a.woff2">
    <script type="text/plain" src="https://challenges.example/turnstile.js"></script>`;
  open();
  fails();
  await vi.advanceTimersByTimeAsync(1000);
  const names = ['css/a.css', 'chunks/b.js', 'chunks/a.js'].map((name) => `https://madison.example/_next/static/${name}`);
  expect(asked.mock.calls).toEqual(names.map((name) => [name, { cache: 'no-cache' }]));
  expect(reload).toHaveBeenCalledOnce();
});

test('it asks for the files of the page also when an error page took the place of the head', async () => {
  document.head.innerHTML = `<link rel="modulepreload" href="https://madison.example${FILE}">`;
  open();
  document.head.innerHTML = '';
  window.dispatchEvent(new ErrorEvent('error', { message: 'TypeError: Importing a module script failed.' }));
  await vi.advanceTimersByTimeAsync(1000);
  expect(asked.mock.calls).toEqual([[`https://madison.example${FILE}`, { cache: 'no-cache' }]]);
  expect(reload).toHaveBeenCalledOnce();
});
