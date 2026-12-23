import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ listSearchIntents: vi.fn(), saveSearchIntents: vi.fn() }));
vi.mock('../repositories/search-intents.repository', () => ({
  listSearchIntents: h.listSearchIntents,
  saveSearchIntents: h.saveSearchIntents,
}));

import { CLASSIFIER_MODEL } from '../../classifier/worker-safe';
import { askSearchIntents } from '../ask-search-intents';
import type { MadisonDb } from '../types';

const db = { fake: true } as unknown as MadisonDb;
/** A made-up company's search intents. */
const settings = {
  instructions: 'What does the person searching this want?',
  products: [{ key: 'gravel', label: 'Gravel', pitch: 'The gravel bikes.' }],
  competitor: 'A rival product.',
  offIntent: 'Nobody who would buy.',
};
const log = { info: vi.fn(), warn: vi.fn() };
const fetchMock = vi.fn();

const classifierAnswer = (choice: string, confidence = 0.9) => ({
  ok: true,
  status: 200,
  json: async () => ({
    answers: { pick: { type: 'choice', choice, confidence, probabilities: { [choice]: confidence } } },
    usage: { input_tokens: 120 },
  }),
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
  h.listSearchIntents.mockResolvedValue(new Map());
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('askSearchIntents through the live classifier transport', () => {
  it('posts one System One choice question per text with the pinned model and the bearer key, and saves the answers stamped with that model', async () => {
    fetchMock.mockResolvedValue(classifierAnswer('off-intent', 0.95));
    const intents = await askSearchIntents({
      db,
      workspaceId: 'acme',
      settings,
      texts: ['Free Stickers'],
      competitors: ['Contoso Cycles'],
      maxAsks: 5,
      classifier: { apiKey: 'classifier-key', log },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.typesafe.ai/v1/systemone');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ Authorization: 'Bearer classifier-key', 'Content-Type': 'application/json' });
    const body = JSON.parse(init.body);
    expect(body.model).toBe(CLASSIFIER_MODEL);
    // A fixed version, not an alias such as `-latest`: the confidence floor was measured on it.
    expect(CLASSIFIER_MODEL).toMatch(/-\d+\.\d+\.\d+$/);
    expect(body.state).toBe('Search: free stickers');
    expect(Object.keys(body.questions)).toEqual(['pick']);
    expect(body.questions.pick.type).toBe('choice');
    expect(Object.keys(body.questions.pick.criteria).slice(-2)).toEqual(['competitor', 'off-intent']);

    expect(h.saveSearchIntents).toHaveBeenCalledWith(db, [
      {
        workspaceId: 'acme',
        text: 'free stickers',
        intent: 'off-intent',
        confidence: 0.95,
        probabilities: { 'off-intent': 0.95 },
        model: CLASSIFIER_MODEL,
      },
    ]);
    expect(intents.get('free stickers')).toMatchObject({ intent: 'off-intent', confidence: 0.95 });
  });

  it('does not ask again a text the pinned model already answered with an intent other than off-intent', async () => {
    h.listSearchIntents.mockResolvedValue(
      new Map([['bike bell', { text: 'bike bell', intent: 'competitor', confidence: 0.9, probabilities: {}, model: CLASSIFIER_MODEL }]]),
    );
    const intents = await askSearchIntents({
      db,
      workspaceId: 'acme',
      settings,
      texts: ['bike bell'],
      competitors: [],
      maxAsks: 5,
      classifier: { apiKey: 'classifier-key', log },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.saveSearchIntents).toHaveBeenCalledWith(db, []);
    expect(intents.get('bike bell')).toMatchObject({ intent: 'competitor' });
  });

  it('saves nothing for a text when the classifier fails, answers off contract or picks an option it was not offered', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ answers: {} }) })
      .mockResolvedValueOnce(classifierAnswer('not-an-option'));
    const intents = await askSearchIntents({
      db,
      workspaceId: 'acme',
      settings,
      texts: ['a', 'b', 'c'],
      competitors: [],
      maxAsks: 5,
      classifier: { apiKey: 'classifier-key', log },
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(h.saveSearchIntents).toHaveBeenCalledWith(db, []);
    expect(intents.size).toBe(0);
  });

  it('never calls the classifier without an api key and keeps the known answers', async () => {
    h.listSearchIntents.mockResolvedValue(
      new Map([['old', { text: 'old', intent: 'off-intent', confidence: 0.8, probabilities: {}, model: CLASSIFIER_MODEL }]]),
    );
    const intents = await askSearchIntents({
      db,
      workspaceId: 'acme',
      settings,
      texts: ['old', 'new'],
      competitors: [],
      maxAsks: 5,
      classifier: { apiKey: undefined, log },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.saveSearchIntents).toHaveBeenCalledWith(db, []);
    expect([...intents.keys()]).toEqual(['old']);
  });

  it('asks at most six texts at a time', async () => {
    let inFlight = 0;
    let peak = 0;
    fetchMock.mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return classifierAnswer('competitor');
    });
    const texts = Array.from({ length: 14 }, (_, i) => `term ${i}`);
    await askSearchIntents({
      db,
      workspaceId: 'acme',
      settings,
      texts,
      competitors: [],
      maxAsks: 14,
      classifier: { apiKey: 'classifier-key', log },
    });
    expect(fetchMock).toHaveBeenCalledTimes(14);
    expect(peak).toBe(6);
    expect(h.saveSearchIntents.mock.calls[0][1]).toHaveLength(14);
  });
});
