import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ requestClassifierChoice: vi.fn(), listSearchIntents: vi.fn(), saveSearchIntents: vi.fn() }));
vi.mock('../../classifier/worker-safe', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../classifier/worker-safe')>()),
  requestClassifierChoice: h.requestClassifierChoice,
  CLASSIFIER_MODEL: 'model-test',
}));
vi.mock('../repositories/search-intents.repository', () => ({
  listSearchIntents: h.listSearchIntents,
  saveSearchIntents: h.saveSearchIntents,
}));

import { askSearchIntents } from '../ask-search-intents';
import type { MadisonDb } from '../types';

const db = { fake: true } as unknown as MadisonDb;
const classifier = { apiKey: 'key', log: { info: vi.fn(), warn: vi.fn() } };
const known = (text: string, model: string, intent = 'gravel') =>
  [text, { text, intent, confidence: 0.9, probabilities: {}, model }] as const;
const offIntent = { choice: 'off-intent', confidence: 0.95, probabilities: { 'off-intent': 0.95 } };
const settings = {
  instructions: 'What does the person searching this want?',
  products: [
    { key: 'gravel', label: 'Gravel', pitch: 'The gravel bikes.' },
    { key: 'helmets', label: 'Helmets' },
  ],
  competitor: 'A rival product.',
  offIntent: 'Nobody who would buy.',
};

beforeEach(() => {
  vi.resetAllMocks();
  h.listSearchIntents.mockResolvedValue(
    new Map([known('bike bell', 'model-test'), known('globex login', 'model-old'), known('fabrikam bikes', 'model-test', 'off-intent')]),
  );
  h.requestClassifierChoice.mockImplementation(async ({ state }: { state: string }) =>
    state === 'Search: gravel bikes' ? null : offIntent,
  );
});

describe('askSearchIntents', () => {
  const texts = ['Gravel bikes', 'gravel bikes ', 'free stickers', 'bike bell', 'globex login', 'Fabrikam Bikes'];
  const ask = (maxAsks: number, stop?: AbortSignal) =>
    askSearchIntents({
      stop,
      db,
      workspaceId: 'acme',
      settings,
      texts,
      competitors: ['Contoso Cycles', 'Fabrikam Bikes'],
      maxAsks,
      classifier,
    });

  it('asks nothing more when the sweep has no time left, and keeps the older answers', async () => {
    const intents = await ask(10, AbortSignal.abort());
    expect(h.requestClassifierChoice).not.toHaveBeenCalled();
    expect(intents.get('bike bell')?.intent).toBe('gravel');
  });

  it('asks once per normalized text the current model never answered or read as off-intent, offering the products, competitor and off-intent', async () => {
    const intents = await ask(10);
    expect(h.requestClassifierChoice.mock.calls.map(([call]) => call.state)).toEqual([
      'Search: gravel bikes',
      'Search: free stickers',
      'Search: globex login',
      'Search: fabrikam bikes',
    ]);
    expect(h.requestClassifierChoice.mock.calls[0][0]).toMatchObject({
      apiKey: 'key',
      purpose: 'madison-search-intent',
      instructions: 'What does the person searching this want?',
    });
    expect(h.requestClassifierChoice.mock.calls[0][0].options).toEqual({
      gravel: 'The gravel bikes.',
      competitor: 'A rival product. For example: Contoso Cycles, Fabrikam Bikes.',
      'off-intent': 'Nobody who would buy.',
    });
    expect(h.saveSearchIntents.mock.calls[0][1].map((row: { text: string }) => row.text)).toEqual([
      'free stickers',
      'globex login',
      'fabrikam bikes',
    ]);
    expect(h.saveSearchIntents.mock.calls[0][1][0]).toEqual({
      workspaceId: 'acme',
      text: 'free stickers',
      intent: 'off-intent',
      confidence: 0.95,
      probabilities: { 'off-intent': 0.95 },
      model: 'model-test',
    });
    expect(intents.get('bike bell')).toMatchObject({ intent: 'gravel' });
    expect(intents.get('globex login')).toMatchObject({ intent: 'off-intent' });
    expect(intents.has('gravel bikes')).toBe(false);
  });

  it('asks at most `maxAsks` texts, in the order given, and keeps the older answers of the rest', async () => {
    const intents = await ask(1);
    expect(h.requestClassifierChoice).toHaveBeenCalledTimes(1);
    expect(intents.get('globex login')).toMatchObject({ model: 'model-old' });
  });

  it('asks the texts never asked before the re-asks', async () => {
    await askSearchIntents({
      db,
      workspaceId: 'acme',
      settings,
      texts: ['globex login', 'fabrikam bikes', 'free stickers'],
      competitors: [],
      maxAsks: 2,
      classifier,
    });
    expect(h.requestClassifierChoice.mock.calls.map(([call]) => call.state)).toEqual(['Search: free stickers', 'Search: globex login']);
  });

  it('stops asking after a run of failed calls and warns, saving what it got', async () => {
    h.requestClassifierChoice.mockResolvedValue(null);
    const texts = Array.from({ length: 40 }, (_, i) => `term ${i}`);
    await askSearchIntents({ db, workspaceId: 'acme', settings, texts, competitors: [], maxAsks: 40, classifier });
    expect(h.requestClassifierChoice).toHaveBeenCalledTimes(12);
    expect(h.saveSearchIntents).toHaveBeenCalledWith(db, []);
    expect(classifier.log.warn).toHaveBeenCalledWith('The classifier did not answer every search intent', {
      asked: 40,
      answered: 0,
      failuresInRow: 12,
    });
  });
});
