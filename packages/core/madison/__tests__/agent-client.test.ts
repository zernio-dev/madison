import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@madison/core/api/errors';
import { logger } from '@madison/core/logger';
import {
  decideAgentStaged,
  closeAgentSession,
  createAgentSession,
  decideAgentAdChange,
  writeAgentTitle,
  writeAgentRuleDraft,
  getAgentJob,
  getAgentOpenRequests,
  readAgentSessionRuntime,
  interruptAgentSession,
  openAgentEventStream,
  readAgentCatalog,
  readAgentProvider,
  resolveAgentRequest,
  rewindAgentSession,
  prepareAgentAdChanges,
  readAgentAdChangeResults,
  sendAgentMessage,
  startAgentAdChanges,
  stopAgentAdChanges,
  wasNotTaken,
} from '../services/agent-client';

const SESSION_ID = '65f0000000000000000000ab';
const session = {
  id: SESSION_ID,
  sdkSessionId: null,
  userEmail: 'mia@example.com',
  permissionMode: 'default',
  model: null,
  status: 'idle',
  lastSeq: 0,
  createdAt: 'x',
  updatedAt: 'x',
};
const job = {
  id: SESSION_ID,
  kind: 'sweep-review',
  params: { sweepId: SESSION_ID },
  status: 'succeeded',
  result: { summary: 's', findings: [] },
  error: null,
  costUsd: 0.02,
  createdAt: 'x',
  startedAt: 'x',
  finishedAt: 'x',
};
const fetchMock = vi.fn<typeof fetch>();
let logged: ReturnType<typeof vi.spyOn>;
/** What the log says about an error: its line has the id that the person reads. */
const logOf = (error: Error): string => {
  const id = /\(Error ID: (\w{8})\)$/.exec(error.message)?.[1];
  return logged.mock.calls.map(([line]: unknown[]) => String(line)).find((line: string) => line.startsWith(`error ${id} `)) ?? 'no line';
};
const rejection = (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: ApiError) => error,
  );

beforeEach(() => {
  vi.resetAllMocks();
  logged = vi.spyOn(logger, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('MADISON_AGENT_URL', 'https://madison-agent.test/');
  vi.stubEnv('MADISON_AGENT_TOKEN', 'token');
  vi.stubEnv('MADISON_AGENT_HEADERS', '');
  vi.stubEnv('MADISON_AGENT_CALLBACK_APP', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('madison agent client', () => {
  it('reads what /health says of the Codex login: the refused access, a refused key and an endpoint', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ codexLogin: 'refused', codexLoginRefused: 'api_key', codexKeyRefused: true, codexEndpoint: true, codexKey: null }),
    );
    expect(await readAgentProvider()).toMatchObject({
      codexLogin: 'refused',
      codexLoginRefused: 'api_key',
      codexKeyRefused: true,
      codexEndpoint: true,
      codexSendsNoKey: true,
    });
    fetchMock.mockResolvedValueOnce(Response.json({ codexLogin: 'none', codexKey: 'app' }));
    expect((await readAgentProvider()).codexSendsNoKey).toBe(false);
    for (const [geminiKey, none] of [
      [null, true],
      ['app', false],
      ['settings', false],
      [undefined, null],
    ] as const) {
      fetchMock.mockResolvedValueOnce(Response.json({ geminiKey }));
      expect((await readAgentProvider()).geminiSendsNoKey).toBe(none);
    }
    fetchMock.mockResolvedValueOnce(Response.json({ lastCall: { claude: 'credit', codex: 'refused', gemini: 'a text of the provider' } }));
    expect((await readAgentProvider()).lastCall).toEqual({ claude: 'credit', codex: 'refused' });
    // An agent from before the fields, or values it does not know: nothing is claimed.
    fetchMock.mockResolvedValueOnce(Response.json({ codexLogin: 'chatgpt', codexLoginRefused: 'api_key', codexEndpoint: 'yes' }));
    expect(await readAgentProvider()).toMatchObject({
      codexLogin: 'chatgpt',
      codexLoginRefused: null,
      codexKeyRefused: false,
      codexEndpoint: null,
      codexSendsNoKey: null,
      lastCall: {},
    });
  });
  it('answers 503 without calling out when the URL or the token is not configured', async () => {
    vi.stubEnv('MADISON_AGENT_TOKEN', '');
    const error = await rejection(interruptAgentSession({ sessionId: SESSION_ID }));
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('asks for a chat title with the message text and reads the title back', async () => {
    fetchMock.mockResolvedValue(Response.json({ title: 'Meta CPA jump' }));
    expect(await writeAgentTitle({ text: 'Why did Meta CPA jump?', sessionId: SESSION_ID })).toBe('Meta CPA jump');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://madison-agent.test/titles');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ text: 'Why did Meta CPA jump?', sessionId: SESSION_ID });
  });
  it('sends the version of the staged set with an approve; an agent service that does not know it publishes nothing, and says why', async () => {
    const about = { sessionId: SESSION_ID, userEmail: 'mia@example.com' };
    fetchMock.mockResolvedValueOnce(Response.json({ ok: true })).mockResolvedValueOnce(Response.json({ ok: true }));
    await decideAgentStaged({ ...about, decision: 'approve', seen: 'v1' });
    await decideAgentStaged({ ...about, decision: 'reject' });
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { decision: 'approve', userEmail: 'mia@example.com', seen: 'v1' },
      { decision: 'reject', userEmail: 'mia@example.com' },
    ]);
    const answer = (status: number, code: string) =>
      fetchMock.mockResolvedValueOnce(Response.json({ error: { code, message: `line ${code}` } }, { status }));
    answer(400, 'invalid_request');
    const old = await rejection(decideAgentStaged({ ...about, decision: 'approve', seen: 'v1' }));
    expect([old.status, old.message]).toEqual([
      409,
      expect.stringMatching(
        /different versions, so nothing was published\. The owner updates both with `npx @zernio\/madison@latest update`/,
      ),
    ]);
    answer(409, 'conflict');
    const changed = await rejection(decideAgentStaged({ ...about, decision: 'approve', seen: 'v1' }));
    expect([changed.status, changed.message]).toEqual([409, 'line conflict']);
  });
  it('asks for a rule draft with the words and the data, and relays the plain line of a refusal', async () => {
    const body = { text: 'twice the usual spend', userEmail: 'mia@example.com', customerId: '1', context: { platform: 'google' } };
    fetchMock.mockResolvedValueOnce(Response.json({ rule: null, problem: 'No such metric.' }));
    expect(await writeAgentRuleDraft(body)).toEqual({ rule: null, problem: 'No such metric.' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://madison-agent.test/rules/draft');
    expect(JSON.parse(String(init?.body))).toEqual(body);
    for (const [status, code, relayed] of [
      [409, 'login_needed', 409],
      [409, 'conflict', 409],
      [503, 'busy', 503],
      [504, 'timeout', 504],
      [502, 'draft_failed', 502],
    ] as const) {
      fetchMock.mockResolvedValueOnce(Response.json({ error: { code, message: `line ${code}` } }, { status }));
      const error = await rejection(writeAgentRuleDraft(body));
      expect({ status: error.status, message: error.message }).toEqual({ status: relayed, message: `line ${code}` });
    }
    fetchMock.mockResolvedValueOnce(Response.json({ rule: { a: 1 }, problem: 'both' }));
    expect((await rejection(writeAgentRuleDraft(body))).status).toBe(502);
  });
  it('creates a session with the bearer and reads it back from the envelope', async () => {
    fetchMock.mockResolvedValue(Response.json({ session }, { status: 201 }));
    const created = await createAgentSession({ id: SESSION_ID, userEmail: 'mia@example.com', permissionMode: 'default' });
    expect(created).toMatchObject({ id: SESSION_ID, status: 'idle', lastSeq: 0 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://madison-agent.test/sessions');
    expect(init?.headers).toEqual({ Authorization: 'Bearer token', 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({ id: SESSION_ID, userEmail: 'mia@example.com', permissionMode: 'default' });
  });
  it("names the callback app madison-agentd sends the session's events to, only when MADISON_AGENT_CALLBACK_APP is set", async () => {
    fetchMock.mockResolvedValue(Response.json({ session }, { status: 201 }));
    vi.stubEnv('MADISON_AGENT_CALLBACK_APP', 'madison');
    await createAgentSession({ id: SESSION_ID, userEmail: 'mia@example.com', permissionMode: 'plan' });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      id: SESSION_ID,
      userEmail: 'mia@example.com',
      permissionMode: 'plan',
      app: 'madison',
    });
  });
  it('sends the headers of MADISON_AGENT_HEADERS with each request, beside its own', async () => {
    fetchMock.mockImplementation(async () => Response.json({ seq: 3 }, { status: 202 }));
    vi.stubEnv('MADISON_AGENT_HEADERS', '{"X-Proxy-Id":"id","X-Proxy-Secret":"shh"}');
    expect(
      await sendAgentMessage({ sessionId: SESSION_ID, messageId: SESSION_ID, text: 'hi', images: [], userEmail: 'mia@example.com' }),
    ).toEqual({ seq: 3 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(init?.headers).toEqual({
      'X-Proxy-Id': 'id',
      'X-Proxy-Secret': 'shh',
      Authorization: 'Bearer token',
      'Content-Type': 'application/json',
    });
    expect(url).toBe(`https://madison-agent.test/sessions/${SESSION_ID}/messages`);
    expect(JSON.parse(String(init?.body))).toEqual({ messageId: SESSION_ID, text: 'hi', images: [], userEmail: 'mia@example.com' });
  });
  it.each([
    ['text that is not JSON', 'X-Proxy-Secret: shh', /not valid JSON/],
    ['a list', '["shh"]', /JSON object/],
    ['a value that is not text', '{"X-Proxy-Secret":1}', /JSON object/],
    ['a name no header can have', '{"X Proxy":"shh"}', /HTTP header/],
    ['the bearer, in any case', '{"authorization":"shh"}', /Authorization/],
    ['a header of the connection', '{"content-length":"shh"}', /Content-Length/],
  ])('answers 503 without calling out when MADISON_AGENT_HEADERS is %s, and does not show the value', async (_what, value, message) => {
    vi.stubEnv('MADISON_AGENT_HEADERS', value);
    const error = await rejection(interruptAgentSession({ sessionId: SESSION_ID }));
    expect(error.status).toBe(503);
    expect(error.message).toMatch(/^This app is not connected to Madison's agent service\./);
    expect(logOf(error)).toMatch(message);
    expect(logOf(error)).not.toContain('shh');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('answers 503 for a token no header can carry, and does not show it', async () => {
    vi.stubEnv('MADISON_AGENT_TOKEN', 'sh\nh');
    const error = await rejection(interruptAgentSession({ sessionId: SESSION_ID }));
    expect(error.status).toBe(503);
    expect(error.message).not.toContain('MADISON_');
    expect(logOf(error)).toContain('MADISON_AGENT_TOKEN has a character that an HTTP header cannot have');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  describe('a proxy in front of the agent that refuses the request', () => {
    const MISSING = 'MADISON_AGENT_HEADERS is not set: the agent sits behind a proxy that needs it';
    const page = (status: number) => async () =>
      new Response('<html>Forbidden</html>', { status, headers: { 'Content-Type': 'text/html' } });
    const calls: Array<[string, () => Promise<unknown>]> = [
      [
        'a message',
        () => sendAgentMessage({ sessionId: SESSION_ID, messageId: SESSION_ID, text: 'hi', images: [], userEmail: 'owner@example.com' }),
      ],
      ['the event stream', () => openAgentEventStream({ sessionId: SESSION_ID, after: 0, signal: new AbortController().signal })],
      ['an ad change', () => decideAgentAdChange({ changeId: 'c1', decision: 'approve', userEmail: 'owner@example.com' })],
    ];
    it.each(calls)('answers %s with a 502, and the log names the setting that is missing', async (_what, send) => {
      for (const status of [401, 403]) {
        fetchMock.mockImplementationOnce(page(status));
        const error = await rejection(send());
        expect(error).toMatchObject({ status: 502, message: expect.stringContaining('Check the settings of the install.') });
        expect(logOf(error)).toContain(MISSING);
      }
    });
    it('names it only then: not when the headers are set, for another status, or for a refusal of the agent itself', async () => {
      const messageAfter = async (answer: () => Promise<Response>) => {
        fetchMock.mockImplementationOnce(answer);
        const error = await rejection(interruptAgentSession({ sessionId: SESSION_ID }));
        expect(error.message).toMatch(/^Something went wrong in Madison\. Try again in a minute\. \(Error ID: /);
        return logOf(error);
      };
      expect(await messageAfter(page(500))).toMatch(/madison-agentd answered 500$/);
      expect(
        await messageAfter(async () =>
          Response.json({ error: { code: 'unauthorized', message: 'missing or invalid bearer token' } }, { status: 401 }),
        ),
      ).toContain('madison-agentd answered 401: missing or invalid bearer token');
      vi.stubEnv('MADISON_AGENT_HEADERS', '{"X-Proxy-Id":"wrong"}');
      expect(await messageAfter(page(403))).toMatch(/madison-agentd answered 403$/);
    });
    it('passes on a refusal of Zernio, which the agent relays as JSON with its status', async () => {
      const refused = { error: 'This ad account is not yours', code: 'forbidden' };
      fetchMock.mockImplementationOnce(async () => Response.json(refused, { status: 403 }));
      expect(await decideAgentAdChange({ changeId: 'c1', decision: 'approve', userEmail: 'owner@example.com' })).toEqual({
        status: 403,
        body: refused,
        asked: true,
        change: null,
        changeStatus: null,
      });
    });
  });
  it('prepares, starts and stops changes that were confirmed together; an older agent service takes them one by one', async () => {
    const changes = [{ changeId: 'c1', seen: 'v1' }];
    const change = {
      id: 'c1',
      type: 'ad_create',
      platform: 'facebook',
      adAccountId: 'act_1',
      targetId: null,
      targetName: null,
      creates: true,
      createdAt: '2026-01-01T10:00:00.000Z',
      diff: [],
    };
    const refused = [{ changeId: 'c2', status: 409, body: { error: 'Not confirmed. Its values changed.' } }];
    fetchMock.mockImplementationOnce(async () =>
      Response.json({ oneByOne: false, batchId: 'b1', accepted: [{ change, waits: true }], refused }),
    );
    const prepare = () => prepareAgentAdChanges({ changes, userEmail: 'mia@example.com' });
    expect(await prepare()).toMatchObject({ batchId: 'b1', accepted: [{ change: { id: 'c1' }, waits: true }], refused });
    expect(JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body))).toEqual({ changes, userEmail: 'mia@example.com' });
    fetchMock.mockImplementationOnce(async () => Response.json({ oneByOne: true }));
    expect(await prepare()).toBeNull();
    const noRoute = async () => Response.json({ error: { code: 'not_found', message: 'no such route' } }, { status: 404 });
    fetchMock.mockImplementationOnce(noRoute);
    expect(await prepare()).toBeNull();
    fetchMock.mockImplementationOnce(async () => Response.json({ error: { code: 'busy', message: 'x' } }, { status: 503 }));
    expect(await rejection(prepare())).toMatchObject({ status: 503 });
    fetchMock.mockImplementationOnce(async () => Response.json({ batchId: 'b1' }));
    expect(await rejection(prepare())).toMatchObject({ status: 502 });

    // A batch that is gone was given back, and the results say so.
    fetchMock.mockImplementationOnce(noRoute);
    await startAgentAdChanges('b1');
    expect(String(fetchMock.mock.lastCall?.[0])).toMatch(/\/ad-change-batches\/b1\/start$/);
    fetchMock.mockImplementationOnce(async () => Response.json({ stopped: ['c1'] }));
    expect(await stopAgentAdChanges([{ changeId: 'c1', batchId: 'b1' }])).toEqual(['c1']);
  });
  it('sends a note with a message, and without it to an agent service that does not know the field', async () => {
    const send = () =>
      sendAgentMessage({
        sessionId: SESSION_ID,
        messageId: SESSION_ID,
        text: 'hi',
        images: [],
        note: '[Madison: done.]',
        userEmail: 'mia@example.com',
      });
    const sent = () => fetchMock.mock.calls.map(([, init]) => (JSON.parse(String(init?.body)) as { note?: string }).note);
    fetchMock.mockImplementation(async () => Response.json({ seq: 3 }, { status: 202 }));
    expect(await send()).toEqual({ seq: 3 });
    fetchMock.mockImplementationOnce(async () =>
      Response.json({ error: { code: 'invalid_request', message: 'unknown field note' } }, { status: 400 }),
    );
    expect(await send()).toEqual({ seq: 3 });
    expect(sent()).toEqual(['[Madison: done.]', '[Madison: done.]', undefined]);
    // Every other refusal stays one.
    fetchMock.mockImplementationOnce(async () => Response.json({ error: { code: 'busy', message: 'x' } }, { status: 503 }));
    expect(await rejection(send())).toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
  it('knows when it is sure that a message was not taken', async () => {
    const send = () =>
      sendAgentMessage({ sessionId: SESSION_ID, messageId: SESSION_ID, text: 'hi', images: [], userEmail: 'mia@example.com' });
    const lost = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: { code } });
    fetchMock.mockRejectedValueOnce(lost('ECONNREFUSED'));
    expect(wasNotTaken(await rejection(send()))).toBe(true);
    fetchMock.mockImplementationOnce(async () => Response.json({ error: { code: 'busy', message: 'x' } }, { status: 503 }));
    expect(wasNotTaken(await rejection(send()))).toBe(true);
    fetchMock.mockRejectedValueOnce(lost('ECONNRESET'));
    expect(wasNotTaken(await rejection(send()))).toBe(false);
    fetchMock.mockImplementationOnce(async () => new Response('<html>', { status: 200 }));
    expect(wasNotTaken(await rejection(send()))).toBe(false);
    expect(wasNotTaken(new Error('the database is away'))).toBe(false);
  });
  it('never sends the message of an app as one of the person: an older agent service refuses it', async () => {
    const bodies = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as { note?: string; fromApp?: string });
    fetchMock.mockImplementation(async () =>
      Response.json({ error: { code: 'invalid_request', message: 'unknown field fromApp' } }, { status: 400 }),
    );
    const message = {
      sessionId: SESSION_ID,
      messageId: SESSION_ID,
      text: 'hi',
      images: [],
      userEmail: 'mia@example.com',
      fromApp: 'Laptop',
    };
    expect(await rejection(sendAgentMessage(message))).toMatchObject({ status: 400 });
    expect(await rejection(sendAgentMessage({ ...message, note: '[Madison: done.]' }))).toMatchObject({ status: 400 });
    expect(bodies().map(({ fromApp }) => fromApp)).toEqual(['Laptop', 'Laptop', 'Laptop']);
  });
  it('reads the results of confirms, and none from an agent service from before them', async () => {
    const confirms = [{ changeId: 'c1', jobId: 'job_1', batchId: null }];
    fetchMock.mockImplementationOnce(async () => Response.json({ results: [{ changeId: 'c1', state: 'done' }] }));
    expect(await readAgentAdChangeResults(confirms)).toEqual([{ changeId: 'c1', state: 'done' }]);
    const sent = () => JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body)) as object;
    expect(sent()).toEqual({ confirms: [{ changeId: 'c1', jobId: 'job_1' }] });
    // The batch is named, and not to a service from before the batches.
    fetchMock.mockImplementationOnce(async () => Response.json({ results: [{ changeId: 'c1', state: 'waiting' }] }));
    expect(await readAgentAdChangeResults([{ changeId: 'c1', jobId: null, batchId: 'b1' }])).toEqual([
      { changeId: 'c1', state: 'waiting' },
    ]);
    expect(sent()).toEqual({ confirms: [{ changeId: 'c1', jobId: null, batchId: 'b1' }] });
    fetchMock.mockImplementationOnce(async () =>
      Response.json({ error: { code: 'invalid_request', message: 'body must NOT have additional properties' } }, { status: 400 }),
    );
    fetchMock.mockImplementationOnce(async () => Response.json({ results: [{ changeId: 'c1', state: 'not_sent' }] }));
    expect(await readAgentAdChangeResults([{ changeId: 'c1', jobId: null, batchId: 'b1' }])).toEqual([
      { changeId: 'c1', state: 'not_sent' },
    ]);
    expect(sent()).toEqual({ confirms: [{ changeId: 'c1', jobId: null }] });
    fetchMock.mockImplementationOnce(async () => new Response('404 Not Found', { status: 404 }));
    expect(await readAgentAdChangeResults(confirms)).toEqual([]);
    fetchMock.mockImplementationOnce(async () => new Response('<html>Log in</html>', { status: 200 }));
    expect(await readAgentAdChangeResults(confirms)).toEqual([]);
  });
  it('tells a confirm that may have reached Zernio from one that did not', async () => {
    const decide = (decision: 'approve' | 'reject' = 'approve') =>
      decideAgentAdChange({ changeId: 'c1', decision, userEmail: 'owner@example.com' });
    const failure = (cause?: object) => Object.assign(new TypeError('fetch failed'), { cause });
    for (const error of [failure({ code: 'UND_ERR_SOCKET' }), failure(), new DOMException('late', 'TimeoutError')]) {
      fetchMock.mockRejectedValueOnce(error);
      expect(await decide()).toMatchObject({
        status: 502,
        asked: true,
        change: null,
        body: { error: expect.stringMatching(/^Madison did not answer\. This change may be on the ad network\. Check the ad account /) },
      });
    }
    fetchMock.mockRejectedValueOnce(failure({ code: 'UND_ERR_SOCKET' }));
    expect(await decide('reject')).toMatchObject({ asked: true, body: { error: expect.stringContaining('reload the list') } });
    for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'UND_ERR_CONNECT_TIMEOUT']) {
      fetchMock.mockRejectedValueOnce(failure({ code }));
      expect(await rejection(decide())).toMatchObject({ status: 502, message: expect.stringContaining('Check that she runs') });
    }
    // Zernio's own answer to a confirm that worked.
    const change = { object: 'ad_change', id: 'c1', status: 'confirmed', job: null, result: {}, error: null };
    fetchMock.mockImplementationOnce(async () => Response.json(change));
    expect(await decide()).toMatchObject({ status: 200, asked: true });
    // A proxy: its login page as the answer, or the way to it.
    fetchMock.mockImplementationOnce(async () => new Response('<html>Log in</html>', { status: 200 }));
    expect(await decide()).toMatchObject({ status: 502, asked: true, change: null });
    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 302, headers: { location: 'https://login.example' } }));
    expect(await rejection(decide())).toMatchObject({ status: 502 });
    const own = async (status: number, code: string) => {
      fetchMock.mockImplementationOnce(async () => Response.json({ error: { code, message: 'x' } }, { status }));
      return (await decide()).asked;
    };
    expect([await own(500, 'internal'), await own(503, 'busy'), await own(409, 'conflict'), await own(404, 'not_found')]).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });
  it('sends images inline and gives a message that may carry megabytes of them a minute to arrive', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    fetchMock.mockImplementation(async () => Response.json({ seq: 3 }, { status: 202 }));
    const images = [{ data: Buffer.alloc(3 * 1024 * 1024, 1).toString('base64'), mediaType: 'image/png' as const }];
    await sendAgentMessage({ sessionId: SESSION_ID, messageId: SESSION_ID, text: '', images, userEmail: 'mia@example.com' });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).images).toEqual(images);
    expect(timeout).toHaveBeenLastCalledWith(60_000);
    await interruptAgentSession({ sessionId: SESSION_ID }).catch(() => {});
    expect(timeout).toHaveBeenLastCalledWith(20_000);
    timeout.mockRestore();
  });
  it('sends madison-agentd the answer without the input the card showed, and reads the open cards', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ok: true }));
    await resolveAgentRequest({
      sessionId: SESSION_ID,
      requestId: 'r1',
      resolution: { kind: 'permission', decision: 'allow', shownInput: { a: 1 } },
      userEmail: 'mia@example.com',
    });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      kind: 'permission',
      decision: 'allow',
      userEmail: 'mia@example.com',
    });
    fetchMock.mockResolvedValueOnce(
      Response.json({
        session,
        openRequests: [{ requestId: 'r1', kind: 'permission', toolUseId: 't', toolName: 'mcp__madison__edit_alert', input: { a: 1 } }],
      }),
    );
    expect(await getAgentOpenRequests({ sessionId: SESSION_ID })).toEqual([
      { requestId: 'r1', kind: 'permission', toolUseId: 't', toolName: 'mcp__madison__edit_alert', input: { a: 1 } },
    ]);
    expect(fetchMock.mock.calls[1][0]).toBe(`https://madison-agent.test/sessions/${SESSION_ID}`);
  });
  it("reads a chat's runtime from GET /sessions/:id, and null from a service that does not say or names one it does not know", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ session, openRequests: [], runtime: 'codex' }));
    expect(await readAgentSessionRuntime({ sessionId: SESSION_ID })).toEqual({ runtime: 'codex', chosen: null });
    expect(fetchMock.mock.calls[0][0]).toBe(`https://madison-agent.test/sessions/${SESSION_ID}`);
    fetchMock.mockResolvedValueOnce(Response.json({ session, openRequests: [] }));
    expect(await readAgentSessionRuntime({ sessionId: SESSION_ID })).toEqual({ runtime: null, chosen: null });
    fetchMock.mockResolvedValueOnce(Response.json({ session, openRequests: [], runtime: 'llama' }));
    expect(await readAgentSessionRuntime({ sessionId: SESSION_ID })).toEqual({ runtime: null, chosen: null });
    fetchMock.mockResolvedValueOnce(Response.json({ session: { ...session, provider: 'gemini', model: 'gemini-x' }, runtime: 'gemini' }));
    expect(await readAgentSessionRuntime({ sessionId: SESSION_ID })).toEqual({
      runtime: 'gemini',
      chosen: { provider: 'gemini', model: 'gemini-x' },
    });
  });
  it.each([
    ['not_found', 404, 404],
    ['invalid_request', 400, 400],
    ['conflict', 409, 409],
    ['busy', 503, 503],
    ['starting', 503, 503],
    ['unauthorized', 401, 502],
    ['internal', 500, 502],
  ])('relays the service error %s (%i) as %i, with its message only when it is for the person', async (code, upstream, relayed) => {
    fetchMock.mockResolvedValue(Response.json({ error: { code, message: 'a turn is running' } }, { status: upstream }));
    const error = await rejection(
      resolveAgentRequest({
        sessionId: SESSION_ID,
        requestId: 'r 1',
        resolution: { kind: 'permission', decision: 'allow' },
        userEmail: 'mia@example.com',
      }),
    );
    expect(error.status).toBe(relayed);
    if (relayed === 502) {
      expect(error.message).not.toContain('a turn is running');
      expect(logOf(error)).toContain('a turn is running');
    } else expect(error.message).toBe('a turn is running');
    expect(fetchMock.mock.calls[0][0]).toBe(`https://madison-agent.test/sessions/${SESSION_ID}/requests/r%201`);
  });
  it('answers 502 when the service is unreachable or answers a shape the contract does not have', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect((await rejection(interruptAgentSession({ sessionId: SESSION_ID }))).status).toBe(502);
    fetchMock.mockResolvedValueOnce(Response.json({ session: { id: 'nope' } }));
    expect((await rejection(createAgentSession({ id: SESSION_ID, userEmail: 'mia@example.com', permissionMode: 'default' }))).status).toBe(
      502,
    );
  });
  it('takes a chat back to before a message, and says so plainly when the service has no rewind yet', async () => {
    const MESSAGE_ID = '65f0000000000000000000cd';
    fetchMock.mockResolvedValueOnce(Response.json({ seq: 9 }));
    expect(await rewindAgentSession({ sessionId: SESSION_ID, messageId: MESSAGE_ID })).toEqual({ seq: 9 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://madison-agent.test/sessions/${SESSION_ID}/rewind`);
    expect(JSON.parse(String(init?.body))).toEqual({ messageId: MESSAGE_ID });

    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 'not_found', message: 'no such route' } }, { status: 404 }));
    const missing = await rejection(rewindAgentSession({ sessionId: SESSION_ID, messageId: MESSAGE_ID }));
    expect(missing.status).toBe(503);
    expect(missing.message).toMatch(/cannot edit messages yet.*Nothing was removed/);

    const old = 'Madison cannot go back to this message: it has no record of where the conversation stood before it.';
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 'conflict', message: old } }, { status: 409 }));
    expect(await rejection(rewindAgentSession({ sessionId: SESSION_ID, messageId: MESSAGE_ID }))).toMatchObject({
      status: 409,
      message: old,
    });
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 'not_found', message: 'message not found' } }, { status: 404 }));
    expect((await rejection(rewindAgentSession({ sessionId: SESSION_ID, messageId: MESSAGE_ID }))).status).toBe(404);
  });
  it('closes a session with a DELETE that carries no body', async () => {
    fetchMock.mockResolvedValue(Response.json({ ok: true }));
    await closeAgentSession({ sessionId: SESSION_ID });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://madison-agent.test/sessions/${SESSION_ID}`);
    expect(init).toMatchObject({ method: 'DELETE', headers: { Authorization: 'Bearer token' }, body: undefined });
  });
  it('reads a job whether or not the service wraps it in an envelope', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ job }));
    expect(await getAgentJob({ jobId: SESSION_ID })).toMatchObject({ id: SESSION_ID, status: 'succeeded', costUsd: 0.02 });
    fetchMock.mockResolvedValueOnce(Response.json(job));
    expect(await getAgentJob({ jobId: SESSION_ID })).toMatchObject({ kind: 'sweep-review', params: { sweepId: SESSION_ID } });
    fetchMock.mockResolvedValueOnce(Response.json({ job: { id: 'nope' } }));
    expect((await rejection(getAgentJob({ jobId: SESSION_ID }))).status).toBe(502);
  });
  it('opens the event stream after a seq with the caller signal, and lets its abort through untouched', async () => {
    const controller = new AbortController();
    fetchMock.mockResolvedValueOnce(new Response('id: 5\n\n', { headers: { 'Content-Type': 'text/event-stream' } }));
    const response = await openAgentEventStream({ sessionId: SESSION_ID, after: 4, signal: controller.signal });
    expect(await response.text()).toBe('id: 5\n\n');
    expect(fetchMock.mock.calls[0][0]).toBe(`https://madison-agent.test/sessions/${SESSION_ID}/events?after=4`);
    const passed = fetchMock.mock.calls[0][1]?.signal;
    expect(passed?.aborted).toBe(false);
    controller.abort();
    expect(passed?.aborted).toBe(true);
    const aborted = new DOMException('aborted', 'AbortError');
    fetchMock.mockRejectedValueOnce(aborted);
    await expect(openAgentEventStream({ sessionId: SESSION_ID, after: 4, signal: controller.signal })).rejects.toBe(aborted);
  });
  it('ends the stream cleanly, keeping what it relayed, when madison-agentd drops its socket mid-stream', async () => {
    const reads = [new TextEncoder().encode('id: 5\n\n')];
    const upstream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = reads.shift();
        if (!chunk) throw new TypeError('terminated', { cause: new Error('other side closed') });
        controller.enqueue(chunk);
      },
    });
    fetchMock.mockResolvedValueOnce(new Response(upstream, { headers: { 'Content-Type': 'text/event-stream' } }));
    const response = await openAgentEventStream({ sessionId: SESSION_ID, after: 4, signal: new AbortController().signal });
    expect(response.headers.get('Content-Type')).toBe('text/event-stream');
    expect(await response.text()).toBe('id: 5\n\n');
  });
  it('cancels the madison-agentd stream when the browser goes away', async () => {
    const cancel = vi.fn();
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { headers: { 'Content-Type': 'text/event-stream' } }));
    const response = await openAgentEventStream({ sessionId: SESSION_ID, after: 4, signal: new AbortController().signal });
    await response.body?.cancel('gone');
    expect(cancel).toHaveBeenCalledWith('gone');
  });
  it("refuses, as 502, a stream answer that is not an event stream, such as a proxy's login page", async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>Log in</html>', { headers: { 'Content-Type': 'text/html' } }));
    const error = await rejection(openAgentEventStream({ sessionId: SESSION_ID, after: 0, signal: new AbortController().signal }));
    expect(error.status).toBe(502);
  });
  it('does not follow a redirect, and answers 502 for it', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: 'https://login.test/' } }));
    expect((await rejection(interruptAgentSession({ sessionId: SESSION_ID }))).status).toBe(502);
    expect(fetchMock.mock.calls[0][1]?.redirect).toBe('manual');
  });
  it('gives up on a stream the service does not start answering, but never times out one that is open', async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockImplementationOnce(
        (_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))),
      );
      const stalled = rejection(openAgentEventStream({ sessionId: SESSION_ID, after: 0, signal: new AbortController().signal }));
      await vi.advanceTimersByTimeAsync(20_000);
      expect((await stalled).status).toBe(502);

      fetchMock.mockResolvedValueOnce(new Response('', { headers: { 'Content-Type': 'text/event-stream' } }));
      await openAgentEventStream({ sessionId: SESSION_ID, after: 0, signal: new AbortController().signal });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetchMock.mock.calls[1][1]?.signal?.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
  it('reads the catalog of what / and @ can name, and answers 502 for a catalog of another shape', async () => {
    const catalog = {
      commands: [
        { name: 'keyword-audit', kind: 'skill', title: 'Keyword audit', description: 'Judge every keyword.', hint: null, group: 'Analyse' },
      ],
      references: [
        { ref: 'assets/brand/logo.svg', kind: 'asset', title: 'Logo', description: '', group: 'Brand', mediaType: 'image/svg+xml' },
      ],
    };
    fetchMock.mockResolvedValueOnce(Response.json(catalog));
    expect(await readAgentCatalog()).toEqual(catalog);
    expect(fetchMock.mock.calls[0][0]).toBe('https://madison-agent.test/catalog');
    expect(fetchMock.mock.calls[0][1]?.method).toBe('GET');

    fetchMock.mockResolvedValueOnce(Response.json({ commands: [{ name: 'keyword-audit', kind: 'skill' }], references: [] }));
    expect((await rejection(readAgentCatalog())).status).toBe(502);
  });
  it('keeps a catalog whose entries are of kinds added after this app was built, products among them', async () => {
    const catalog = {
      commands: [{ name: 'weekly-plan', kind: 'macro', title: 'Weekly plan', description: '', hint: null, group: 'Plan' }],
      references: [
        { ref: 'products/gravel-bikes', kind: 'product', title: 'Gravel bikes', description: '', group: 'Products', mediaType: null },
        { ref: 'campaigns/bike-bags', kind: 'campaign', title: 'Bike bags', description: '', group: 'Campaigns', mediaType: null },
      ],
    };
    fetchMock.mockResolvedValueOnce(Response.json(catalog));
    expect(await readAgentCatalog()).toEqual(catalog);
  });
  it('relays a service that has no catalog route yet as not found', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 'not_found', message: 'no such route' } }, { status: 404 }));
    expect((await rejection(readAgentCatalog())).status).toBe(404);
  });
});
