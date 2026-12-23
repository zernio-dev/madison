import { describe, expect, it, vi } from 'vitest';

vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));

import { hadModel } from '../setup/had-model';
import type { MadisonDb } from '../types';
import { fakeDb, normalize, type Statement } from './fake-db';

describe('hadModel', () => {
  it('is no without a key, a chat, a review that came back, or a finished step of the model', async () => {
    const statements: Statement[] = [];
    expect(await hadModel(() => fakeDb({ statements }), 'zernio')).toBe(false);
    expect(statements).toHaveLength(4);
    for (const { values } of statements) expect(values).toContain('zernio');
    const texts = statements.map(({ text }) => normalize(text)).join(' ');
    for (const table of ['madison_secrets', 'madison_chat_sessions', 'madison_agent_jobs', 'madison_state'])
      expect(texts).toContain(`from "${table}"`);
    expect(statements.flatMap(({ values }) => values)).toEqual(
      expect.arrayContaining(['succeeded', 'install:setup-story', 'openai-api-key']),
    );
    expect(texts).toContain("->> 'claude' = 'done'");
  });

  it('is yes with one of them, also with a key alone, which need not open', async () => {
    for (const found of [0, 1, 2, 3]) {
      const rows = [0, 1, 2, 3].map((at) => (at === found ? [['a']] : []));
      expect(await hadModel(() => fakeDb({ statements: [], rows }), 'zernio')).toBe(true);
    }
  });

  it('is yes when it cannot be read: nothing goes quiet by mistake', async () => {
    const noDatabase = (): MadisonDb => {
      throw new Error('no database');
    };
    expect(await hadModel(noDatabase, 'zernio')).toBe(true);
  });
});
