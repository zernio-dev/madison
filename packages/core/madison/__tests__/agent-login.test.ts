import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentGateSchema, agentLoginAnswerSchema, agentNeedsLogin, modelLoginOf } from '../agent-login';
import { proveAgentLogin, readAgentState, requireSignedInAgent } from '../services/agent-client';

const agent = { baseUrl: 'https://agent.test/', token: 'token' };
const fetchMock = vi.fn<typeof fetch>();
const login = (state: string) => ({ ok: true, login: { state, setup: 'docker', kind: null, setting: null } });
/** A Codex install (MADISON_PROVIDER=codex): its Claude login is needed (none), and only Codex's login counts. */
const codex = (codexLogin: string, settingsKey = false) => ({
  ...login('needed'),
  provider: {
    chosen: 'codex',
    chosenFrom: 'settings',
    running: 'codex',
    keysInSettings: { openai: settingsKey, gemini: false, endpoint: false },
  },
  codexLogin,
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('agentNeedsLogin', () => {
  it('is true only when the health answer says that a login is needed', async () => {
    for (const [state, needed] of [
      ['needed', true],
      ['ok', false],
      ['unknown', false],
    ] as const) {
      fetchMock.mockResolvedValueOnce(Response.json(login(state)));
      expect(await agentNeedsLogin(agent)).toBe(needed);
    }
    expect(fetchMock.mock.calls[0][0]).toBe('https://agent.test/health');
  });
  it('on a Codex install, holds work only when Codex has no key of the settings and no login, whatever the Claude login', async () => {
    for (const [answer, needed] of [
      [codex('none'), true],
      [codex('missing'), true],
      // A working Claude login does not open a Codex install: Codex runs the work.
      [{ ...codex('none'), login: { state: 'ok', setup: 'docker', kind: null, setting: null } }, true],
      [codex('none', true), false],
      // codexKey, from a service that has it, wins over keysInSettings: a key typed in the page counts, and null is no key.
      [{ ...codex('none'), codexKey: 'app' }, false],
      [{ ...codex('missing'), codexKey: 'settings' }, false],
      [{ ...codex('none', true), codexKey: null }, true],
      [{ ...codex('chatgpt'), codexKey: null }, false],
      [codex('chatgpt'), false],
      [codex('api_key'), false],
      [codex('unknown'), false],
      // A Claude install with the same Codex fields: its Claude login decides.
      [{ ...codex('chatgpt'), provider: { running: 'claude' } }, true],
      // A Codex install whose answer has no codexLogin: not known, so nothing is held (as a missing Claude login state).
      [{ ...login('needed'), provider: { running: 'codex' } }, false],
      // A provider field that is not an object, or a runtime the app does not know: the Claude rule decides.
      [{ ...codex('chatgpt'), provider: 'codex' }, true],
      [{ ...codex('chatgpt'), provider: { running: 'gemini' } }, true],
    ] as const) {
      fetchMock.mockResolvedValueOnce(Response.json(answer));
      expect(await agentNeedsLogin(agent)).toBe(needed);
    }
  });
  it('on a Codex install, an expired ChatGPT login (refused) or a refused key holds work; a key wins over a refused login', async () => {
    for (const [answer, needed] of [
      [codex('refused'), true],
      [{ ...codex('refused'), codexKey: null }, true],
      // A key of the settings or of the page is what Codex uses then: a refused ChatGPT login does not hold it.
      [{ ...codex('refused'), codexKey: 'app' }, false],
      [codex('refused', true), false],
      // The key in use was refused: held, and it is the key, never the ChatGPT login.
      [{ ...codex('chatgpt'), codexKey: 'app', codexKeyRefused: true }, true],
      [{ ...codex('none', true), codexKeyRefused: true }, true],
      // codexKeyRefused with no key in use says nothing more: the login decides.
      [{ ...codex('chatgpt'), codexKey: null, codexKeyRefused: true }, false],
      // Anything but true is ignored.
      [{ ...codex('chatgpt'), codexKey: 'app', codexKeyRefused: 'yes' }, false],
    ] as const) {
      fetchMock.mockResolvedValueOnce(Response.json(answer));
      expect(await agentNeedsLogin(agent)).toBe(needed);
    }
    expect(modelLoginOf(agentGateSchema.parse(codex('refused')))).toEqual({
      runtime: 'codex',
      needed: true,
      signedIn: false,
      how: null,
      refused: 'login',
    });
    expect(modelLoginOf(agentGateSchema.parse({ ...codex('chatgpt'), codexKey: 'settings', codexKeyRefused: true }))).toEqual({
      runtime: 'codex',
      needed: true,
      signedIn: false,
      how: 'settings_key',
      refused: 'key',
    });
    expect(modelLoginOf(agentGateSchema.parse(codex('chatgpt')))).not.toHaveProperty('refused');
  });
  it('on a Codex install, names the login of codex login that was refused: the ChatGPT login or its saved key', () => {
    const of = (answer: Record<string, unknown>) => modelLoginOf(agentGateSchema.parse(answer));
    expect(of({ ...codex('refused'), codexKey: null, codexLoginRefused: 'api_key' })).toMatchObject({ needed: true, refused: 'login_key' });
    expect(of({ ...codex('refused'), codexKey: null, codexLoginRefused: 'chatgpt' })).toMatchObject({ needed: true, refused: 'login' });
    // A service from before the field: a refused login is the ChatGPT login, as before; a value it does not know is the same.
    expect(of({ ...codex('refused'), codexKey: null })).toMatchObject({ refused: 'login' });
    expect(of({ ...codex('refused'), codexKey: null, codexLoginRefused: 'other' })).toMatchObject({ refused: 'login' });
    // No Codex program is not the same as no login: a login does not repair it.
    expect(of(codex('missing'))).toMatchObject({ needed: true, programMissing: true });
    for (const answer of [codex('none'), { ...codex('missing'), codexKey: 'app' }]) expect(of(answer)).not.toHaveProperty('programMissing');
  });
  it('on a Codex install, an endpoint with no key is a key needed, never logged in with ChatGPT', async () => {
    const of = (answer: Record<string, unknown>) => modelLoginOf(agentGateSchema.parse(answer));
    expect(of({ ...codex('chatgpt'), codexKey: null, codexEndpoint: true })).toEqual({
      runtime: 'codex',
      needed: true,
      signedIn: false,
      how: null,
      endpoint: true,
      endpointKeyMissing: true,
    });
    // Nor a refused ChatGPT login: the endpoint never uses it.
    expect(of({ ...codex('refused'), codexKey: null, codexEndpoint: true })).not.toHaveProperty('refused');
    // The endpoint's key typed in the page: logged in, and a refusal of it is the key's.
    expect(of({ ...codex('chatgpt'), codexKey: 'app', codexEndpoint: true })).toMatchObject({
      needed: false,
      how: 'app_key',
      endpoint: true,
    });
    expect(of({ ...codex('chatgpt'), codexKey: 'app', codexEndpoint: true, codexKeyRefused: true })).toMatchObject({
      needed: true,
      refused: 'key',
    });
    // A codexKey that this web app does not know is not "no key": the endpoint is not held for it.
    expect(of({ ...codex('chatgpt'), codexKey: 'vault', codexEndpoint: true })).not.toHaveProperty('endpointKeyMissing', true);
    fetchMock.mockResolvedValueOnce(Response.json({ ...codex('chatgpt'), codexKey: null, codexEndpoint: true }));
    expect(await agentNeedsLogin(agent)).toBe(true);
  });
  it('on a Gemini install, holds work only when it has no Gemini key, whatever the Claude login', async () => {
    const gemini = (geminiKey: unknown, claude = 'needed') => ({ ...login(claude), provider: { running: 'gemini' }, geminiKey });
    for (const [answer, needed] of [
      [gemini(null), true],
      [gemini(null, 'ok'), true],
      [gemini('settings'), false],
      [gemini('app'), false],
      // A Gemini service from before geminiKey ran titles, jobs and drafts on Claude: the Claude rule stays.
      [{ ...login('needed'), provider: { running: 'gemini' } }, true],
      [{ ...login('ok'), provider: { running: 'gemini' } }, false],
      // geminiKey on a Codex or a Claude install says nothing.
      [{ ...codex('chatgpt'), geminiKey: null }, false],
      [{ ...login('needed'), geminiKey: 'app' }, true],
    ] as const) {
      fetchMock.mockResolvedValueOnce(Response.json(answer));
      expect(await agentNeedsLogin(agent)).toBe(needed);
    }
  });
  it('holds nothing back for an older service, an error, a page that is not JSON or no answer', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ok: true }));
    expect(await agentNeedsLogin(agent)).toBe(false);
    fetchMock.mockResolvedValueOnce(Response.json(login('needed'), { status: 503 }));
    expect(await agentNeedsLogin(agent)).toBe(false);
    fetchMock.mockResolvedValueOnce(new Response('<html>'));
    expect(await agentNeedsLogin(agent)).toBe(false);
    fetchMock.mockRejectedValueOnce(new Error('refused'));
    expect(await agentNeedsLogin(agent)).toBe(false);
  });
});

describe('requireSignedInAgent', () => {
  beforeEach(() => {
    vi.stubEnv('MADISON_AGENT_URL', 'https://agent.test');
    vi.stubEnv('MADISON_AGENT_TOKEN', 'token');
  });
  afterEach(() => vi.unstubAllEnvs());
  it('refuses a job that staff start while a login is needed, and says where to log in', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(login('needed')));
    await expect(requireSignedInAgent()).rejects.toMatchObject({
      status: 503,
      message: expect.stringMatching(/login first: to Claude, to OpenAI on a Codex install, or a Gemini key/),
    });
    fetchMock.mockResolvedValueOnce(Response.json(login('ok')));
    await expect(requireSignedInAgent()).resolves.toMatchObject({ baseUrl: 'https://agent.test' });
    // A Codex install with no key and no login is refused; one with OPENAI_API_KEY in its settings is open, with no Claude login.
    fetchMock.mockResolvedValueOnce(Response.json(codex('none')));
    await expect(requireSignedInAgent()).rejects.toMatchObject({ status: 503 });
    fetchMock.mockResolvedValueOnce(Response.json(codex('none', true)));
    await expect(requireSignedInAgent()).resolves.toMatchObject({ baseUrl: 'https://agent.test' });
  });
});

describe('readAgentState', () => {
  beforeEach(() => {
    vi.stubEnv('MADISON_AGENT_URL', 'https://agent.test');
    vi.stubEnv('MADISON_AGENT_TOKEN', 'token');
  });
  afterEach(() => vi.unstubAllEnvs());
  it('takes the version of Claude Code only when it is a version number, and null from an older service', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...login('ok'), claudeCode: { installed: true, version: '2.1.346' } }));
    expect((await readAgentState()).claudeCode).toEqual({ installed: true, version: '2.1.346' });
    fetchMock.mockResolvedValueOnce(Response.json({ ...login('ok'), claudeCode: { installed: true, version: '<b>2.1</b>' } }));
    expect((await readAgentState()).claudeCode).toEqual({ installed: true, version: null });
    fetchMock.mockResolvedValueOnce(Response.json(login('ok')));
    expect((await readAgentState()).claudeCode).toBeNull();
  });
});

describe('agentLoginAnswerSchema', () => {
  it('keeps the state when a newer service names a kind or a setting that this app does not know', () => {
    expect(agentLoginAnswerSchema.parse({ login: { state: 'needed', setup: 'moon', kind: 'new', setting: 'OTHER' } }).login).toEqual({
      state: 'needed',
      setup: 'computer',
      kind: null,
      setting: null,
    });
  });
});

describe('proveAgentLogin', () => {
  it('asks for one short message to Claude, and gives what it showed', async () => {
    vi.stubEnv('MADISON_AGENT_URL', agent.baseUrl);
    vi.stubEnv('MADISON_AGENT_TOKEN', agent.token);
    for (const [proof, given] of [
      ['refused', 'refused'],
      [null, null],
      // A service from before `proof`.
      [undefined, 'unclear'],
    ]) {
      fetchMock.mockResolvedValueOnce(Response.json({ ...login('needed'), proof }));
      expect(await proveAgentLogin()).toMatchObject({ login: { state: 'needed' }, proof: given });
    }
    expect(String(fetchMock.mock.calls[0]![0])).toBe('https://agent.test/login/check?prove=1');
    vi.unstubAllEnvs();
  });
});
