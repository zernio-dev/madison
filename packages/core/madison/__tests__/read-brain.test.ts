import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiError } from '@madison/core/api/errors';
import { readBrain } from '../brain/read-brain';
import { readBrainText } from '../brain/read-text';

const fetchMock = vi.fn<typeof fetch>();
const rejection = (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: ApiError) => error,
  );

const brain = {
  head: { sha: '0a1b2c3d4e5f', date: '2026-11-20T09:00:00Z' },
  alwaysLoaded: { bytes: 30000, cap: 36000 },
  starter: true,
  nodes: [
    {
      id: 'job/proposals',
      kind: 'job',
      title: 'Proposals',
      description: '',
      group: 'Jobs',
      ref: null,
      bytes: 900,
      updated: null,
      lastCommit: null,
      openQuestions: [],
      learnings: [],
    },
    {
      id: 'knowledge/products/gravel-bikes.md',
      kind: 'product',
      title: 'Gravel bikes',
      description: 'What it does.',
      group: 'Products',
      ref: 'products/gravel-bikes',
      bytes: 4000,
      updated: '2026-11-09',
      lastCommit: { sha: 'abc', date: '2026-11-09T10:00:00Z', subject: 'knowledge: prices' },
      openQuestions: ['Who owns pricing?'],
      learnings: [{ date: '2026-11-10', who: 'Leo', learning: 'Name no rival price.', kind: 'copy decision' }],
    },
  ],
  edges: [
    { from: 'job/proposals', to: 'knowledge/products/gravel-bikes.md', kind: 'writes', broken: false },
    { from: 'knowledge/products/gravel-bikes.md', to: 'assets/copy/gone.md', kind: 'mentions', broken: true },
  ],
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('MADISON_AGENT_URL', 'https://madison-agent.test');
  vi.stubEnv('MADISON_AGENT_TOKEN', 'token');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('readBrainText', () => {
  it('asks madison-agentd for the text of a file, and passes its 404 on: no file is read here', async () => {
    const file = { kind: 'text', path: '../a b.md', size: 2, markdown: true, content: 'Hi' };
    fetchMock.mockResolvedValueOnce(Response.json(file));
    expect(await readBrainText({ path: '../a b.md' })).toEqual(file);
    expect(fetchMock.mock.calls[0]![0]).toBe('https://madison-agent.test/brain/text?path=..%2Fa%20b.md');
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 'not_found', message: 'no such file on the map' } }, { status: 404 }));
    expect(await rejection(readBrainText({ path: 'CLAUDE.md' }))).toMatchObject({ status: 404 });
  });
});

describe('readBrain', () => {
  it('reads GET /brain with the bearer and keeps link kinds added after this app was built', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(brain));
    expect(await readBrain()).toEqual(brain);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://madison-agent.test/brain');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer token' });
  });

  it('reads no starter flag from a service that predates it as false', async () => {
    const { starter: _starter, ...older } = brain;
    fetchMock.mockResolvedValueOnce(Response.json(older));
    expect((await readBrain()).starter).toBe(false);
  });

  it('answers 503 when madison-agentd cannot be reached', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    const error = await rejection(readBrain());
    expect(error.status).toBe(503);
  });

  it('answers 503 without calling out when the agent is not configured', async () => {
    vi.stubEnv('MADISON_AGENT_URL', '');
    expect((await rejection(readBrain())).status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps 502 for an answer of another shape, which is not an outage', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ nodes: 'no' }));
    expect((await rejection(readBrain())).status).toBe(502);
  });
});
