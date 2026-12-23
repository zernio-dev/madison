import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ listSearchIntents: vi.fn(), saveSearchIntents: vi.fn() }));
vi.mock('@madison/core/logger', () => {
  throw new Error('the worker-side classifier path must not load the app logger');
});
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
const fetchMock = vi.fn();
const log = { info: vi.fn(), warn: vi.fn() };

function classifierAnswers(answers: unknown, status = 200): Response {
  return new Response(JSON.stringify({ answers, usage: { input_tokens: 20 } }), { status });
}

const ask = (apiKey: string | undefined, texts = ['Gravel bikes']) =>
  askSearchIntents({
    db,
    workspaceId: 'acme',
    settings,
    texts,
    competitors: ['Contoso Cycles'],
    maxAsks: 10,
    classifier: { apiKey, log },
  });

beforeEach(() => {
  vi.resetAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
  vi.stubEnv('CLASSIFIER_API_KEY', 'key_from_app_env');
  h.listSearchIntents.mockResolvedValue(new Map());
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('askSearchIntents asks the classifier through the transport the worker passes', () => {
  it('sends the transport key, not CLASSIFIER_API_KEY, with the pinned model, a 10 s timeout and one pick question over the catalog, competitor and off-intent', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    fetchMock.mockResolvedValue(
      classifierAnswers({ pick: { type: 'choice', choice: 'gravel', confidence: 0.92, probabilities: { gravel: 0.92 } } }),
    );

    await ask('key_from_worker');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.typesafe.ai/v1/systemone');
    expect(init.headers.Authorization).toBe('Bearer key_from_worker');
    expect(timeout.mock.calls).toEqual([[10_000]]);
    const body = JSON.parse(init.body);
    expect(body.model).toBe(CLASSIFIER_MODEL);
    expect(body.state).toBe('Search: gravel bikes');
    expect(Object.keys(body.questions)).toEqual(['pick']);
    expect(body.questions.pick.type).toBe('choice');
    expect(Object.keys(body.questions.pick.criteria)).toEqual(expect.arrayContaining(['gravel', 'competitor', 'off-intent']));
  });

  it('saves the pick stamped with the pinned model and returns it keyed by normalized text', async () => {
    fetchMock.mockResolvedValue(
      classifierAnswers({
        pick: { type: 'choice', choice: 'competitor', confidence: 0.8, probabilities: { competitor: 0.8, 'off-intent': 0.2 } },
      }),
    );

    const intents = await ask('key_from_worker');

    expect(h.saveSearchIntents).toHaveBeenCalledWith(db, [
      {
        workspaceId: 'acme',
        text: 'gravel bikes',
        intent: 'competitor',
        confidence: 0.8,
        probabilities: { competitor: 0.8, 'off-intent': 0.2 },
        model: CLASSIFIER_MODEL,
      },
    ]);
    expect(intents.get('gravel bikes')).toMatchObject({ intent: 'competitor', model: CLASSIFIER_MODEL });
  });

  it('records the call on the transport log', async () => {
    fetchMock.mockResolvedValue(
      classifierAnswers({ pick: { type: 'choice', choice: 'gravel', confidence: 0.9, probabilities: { gravel: 0.9 } } }),
    );

    await ask('key_from_worker');

    expect(log.info).toHaveBeenCalled();
  });

  it('does not re-ask a text the pinned model already answered with a product', async () => {
    h.listSearchIntents.mockResolvedValue(
      new Map([['gravel bikes', { text: 'gravel bikes', intent: 'gravel', confidence: 0.9, probabilities: {}, model: CLASSIFIER_MODEL }]]),
    );

    await ask('key_from_worker');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('saves nothing and warns on the transport log when the classifier answers with an HTTP error, without retrying', async () => {
    fetchMock.mockResolvedValue(classifierAnswers({}, 429));

    const intents = await ask('key_from_worker');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(h.saveSearchIntents).toHaveBeenCalledWith(db, []);
    expect(intents.has('gravel bikes')).toBe(false);
    expect(log.warn).toHaveBeenCalled();
  });

  it('saves nothing when the classifier picks an intent that was not offered', async () => {
    fetchMock.mockResolvedValue(
      classifierAnswers({ pick: { type: 'choice', choice: 'gardening', confidence: 0.9, probabilities: { gardening: 0.9 } } }),
    );

    await ask('key_from_worker');

    expect(h.saveSearchIntents).toHaveBeenCalledWith(db, []);
  });

  it('sends nothing when the transport has no key, even with CLASSIFIER_API_KEY set', async () => {
    await ask(undefined);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.saveSearchIntents).toHaveBeenCalledWith(db, []);
  });
});
