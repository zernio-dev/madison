import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ hadModel: vi.fn() }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('../setup/had-model', async (original) => ({ ...(await original<object>()), hadModel: h.hadModel }));

import { seal, sealKeys } from '../secrets/seal';
import { readModelState } from '../setup/model-state';
import type { MadisonDb } from '../types';
import { fakeDb, normalize, type Statement } from './fake-db';

const WS = 'ws-a';
const settings = { MADISON_SECRET_KEY: 'ab'.repeat(32) };
const chose = (provider: string, purpose = `${WS}/model-choice`) =>
  seal(JSON.stringify({ provider, model: null }), { keys: sealKeys(settings)!, purpose });

describe('the state of the model in a hosted workspace', () => {
  const state = async (names: string[], { choice, provider }: { choice?: string; provider?: 'claude' | 'codex' | 'gemini' } = {}) => {
    const statements: Statement[] = [];
    const db = fakeDb({ statements, rows: [names.map((name) => [name]), choice ? [[choice, '']] : []] });
    return { state: await readModelState(db, WS, { settings, ...(provider ? { provider } : {}) }), statements };
  };

  it('is ready with the key of the provider that the workspace chose, and none without it', async () => {
    expect((await state([])).state).toBe('none');
    expect((await state(['anthropic-api-key'])).state).toBe('ready');
    expect((await state(['openai-api-key'])).state).toBe('none');
    expect((await state(['openai-api-key', 'model-choice'], { choice: chose('codex') })).state).toBe('ready');
    expect((await state(['anthropic-api-key', 'model-choice'], { choice: chose('gemini') })).state).toBe('none');
  });

  it('asks for the key of the provider of a chat that exists, whatever the workspace chose since', async () => {
    const chat = { choice: chose('gemini'), provider: 'claude' as const };
    expect((await state(['gemini-api-key', 'model-choice'], chat)).state).toBe('none');
    expect((await state(['anthropic-api-key', 'model-choice'], chat)).state).toBe('ready');
  });

  it('is unknown when the choice does not open: nothing is held back', async () => {
    expect((await state(['model-choice'], { choice: chose('codex', 'other') })).state).toBe('unknown');
  });

  it('reads the names of the rows of this workspace, and never the row of a key', async () => {
    const { statements } = await state(['openai-api-key', 'model-choice'], { choice: chose('codex') });
    expect(statements).toHaveLength(2);
    for (const { values } of statements) expect(values).toContain(WS);
    const [names, choice] = statements;
    expect(normalize(names.text)).not.toContain('sealed');
    expect(choice.values).toContain('model-choice');
    expect(choice.values.join(' ')).not.toContain('api-key');
  });

  it('is unknown when the database does not answer', async () => {
    const broken = {
      select: () => {
        throw new Error('no database');
      },
    } as unknown as MadisonDb;
    expect(await readModelState(broken, WS, { settings })).toBe('unknown');
  });
});

describe('the state of the model on a self-hosted Madison', () => {
  const agent = { baseUrl: 'http://127.0.0.1:1', token: 'made-up' };
  let health: () => Response;
  const state = () => readModelState({} as MadisonDb, WS, { agent });
  const login = (over: object) => ({ login: { state: 'needed', setup: 'computer', kind: null, setting: null, ...over } });
  beforeEach(() => {
    h.hadModel.mockReset().mockResolvedValue(false);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => health()),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is none only when there is no login at all and there never was a model', async () => {
    health = () => Response.json(login({}));
    expect(await state()).toBe('none');
    h.hadModel.mockResolvedValue(true);
    expect(await state()).toBe('lost');
  });

  it('is lost for a login that is refused, and for a fault that no login repairs', async () => {
    health = () => Response.json(login({ kind: 'login' }));
    expect(await state()).toBe('lost');
    health = () => Response.json({ provider: { running: 'codex' }, codexLogin: 'missing', codexKey: null });
    expect(await state()).toBe('lost');
    health = () => Response.json({ provider: { running: 'codex' }, codexLogin: 'none', codexKey: null });
    expect(await state()).toBe('none');
  });

  it('is unknown when the agent service does not answer in the time that the caller has', async () => {
    vi.mocked(fetch).mockImplementation(
      (_url, init) => new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('too late')))),
    );
    expect(await readModelState({} as MadisonDb, WS, { agent, limitMs: 20 })).toBe('unknown');
  });

  it('is ready with a login that works, and unknown without a clear answer', async () => {
    health = () => Response.json(login({ state: 'ok', kind: 'login' }));
    expect(await state()).toBe('ready');
    for (const answer of [
      () => Response.json(login({ state: 'unknown' })),
      () => Response.json({ error: 'down' }, { status: 503 }),
      () => new Response('not JSON'),
      () => {
        throw new Error('no agent');
      },
    ]) {
      health = answer;
      expect(await state()).toBe('unknown');
    }
  });
});
