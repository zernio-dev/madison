import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock('../../db', () => ({ getDb: h.getDb }));
vi.mock('../brain/read-brain', () => ({ readBrain: vi.fn() }));

import { isAppOpen } from '../setup/setup-gate';
import { fakeDb, normalize, type Statement } from './fake-db';

const DONE = 'install:setup-done';
const STORY = 'install:setup-story';
/** No Zernio key in the settings of the process. */
const NO_KEY = {};

let statements: Statement[];
/** What the queries answer, in order: the marks, then the saved keys, a check and a chat, then the stored map. */
const answers = (...rows: unknown[][][]) => h.getDb.mockReturnValue(fakeDb({ statements, rows }));
const KEYS = [['zernio-login']];
const ONE = [['x']];
const NONE: unknown[][] = [];
const written = () => statements.filter(({ text }) => normalize(text).startsWith('insert'));

beforeEach(() => {
  statements = [];
});

describe('isAppOpen', () => {
  it('is open once the end of the set-up was pressed, and asks nothing else', async () => {
    answers([
      [STORY, { gate: 'closed' }],
      [DONE, null],
    ]);
    expect(await isAppOpen(NO_KEY)).toBe(true);
    expect(statements).toHaveLength(1);
    expect(statements[0].values).toEqual(expect.arrayContaining([DONE, STORY, 'workspace.adopted']));
  });

  it('closes a new workspace, and stores that', async () => {
    answers(NONE, NONE, NONE, NONE, [[{ gate: 'closed' }]]);
    expect(await isAppOpen(NO_KEY)).toBe(false);
    expect(written()).toHaveLength(1);
    expect(written()[0].values).toContain(JSON.stringify({ gate: 'closed' }));
  });

  it.each([
    ['saved keys and a check', KEYS, ONE, NONE, NO_KEY],
    ['saved keys and a chat', KEYS, NONE, ONE, NO_KEY],
    ['a Zernio key of the settings and a check', NONE, ONE, NONE, { ZERNIO_API_KEY: 'sk_made_up' }],
  ])('opens a workspace that was in use before: %s', async (_name, keys, checks, chats, settings) => {
    answers(NONE, keys, checks, chats, [[{ gate: 'open' }]]);
    expect(await isAppOpen(settings)).toBe(true);
    expect(written()[0].values).toContain(JSON.stringify({ gate: 'open' }));
  });

  it.each([
    ['saved keys alone', KEYS, NONE, NONE],
    ['a check or a chat with no key', NONE, ONE, ONE],
  ])('does not open %s', async (_name, keys, checks, chats) => {
    answers(NONE, keys, checks, chats, [[{ gate: 'closed' }]]);
    expect(await isAppOpen(NO_KEY)).toBe(false);
  });

  it('counts no check and no chat from before the cloud adopted the workspace', async () => {
    answers(NONE, KEYS, NONE, NONE, [[{ gate: 'closed' }]]);
    await isAppOpen(NO_KEY);
    for (const table of ['madison_sweeps', 'madison_chat_sessions']) {
      const asked = statements.find(({ text }) => normalize(text).includes(`from "${table}"`))!;
      expect(normalize(asked.text)).toContain(`"created_at" > "${table}"."created_at"`);
      expect(asked.values).toContain('workspace.adopted');
    }
  });

  it('does not take the choice of a model for a saved key', async () => {
    answers(NONE, NONE, ONE, ONE, [[{ gate: 'closed' }]]);
    await isAppOpen(NO_KEY);
    const secrets = statements.find(({ text }) => text.includes('madison_secrets'))!;
    expect(normalize(secrets.text)).toContain('"name" <> $');
    expect(secrets.values).toContain('model-choice');
  });

  it('decides once: a check that starts during the set-up does not open it, and a key that goes does not close it', async () => {
    answers([[STORY, { gate: 'closed', connect: 'done' }]]);
    expect(await isAppOpen(NO_KEY)).toBe(false);
    answers([[STORY, { gate: 'open' }]]);
    expect(await isAppOpen(NO_KEY)).toBe(true);
    expect(statements).toHaveLength(2);
  });

  it('of two first looks at once the one that is stored first decides for both', async () => {
    answers(NONE, KEYS, ONE, NONE, [[{ gate: 'closed' }]]);
    expect(await isAppOpen(NO_KEY)).toBe(false);
    // What is stored wins over what is written.
    expect(normalize(written()[0].text)).toMatch(/do update set "pending_findings" = \$\d+::jsonb \|\| coalesce\(.* returning/);
  });

  it('throws when it cannot read or store, and stores nothing', async () => {
    h.getDb.mockImplementation(() => {
      throw new Error('no database');
    });
    await expect(isAppOpen(NO_KEY)).rejects.toThrow('no database');
  });
});
