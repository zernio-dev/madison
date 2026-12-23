import { beforeEach, describe, expect, it, vi } from 'vitest';

// The model's login of a workspace of the cloud: its chosen provider and whether that provider's API key is stored,
// never the agent service of an install, which the cloud does not have.

const h = vi.hoisted(() => ({ readAgentState: vi.fn(), readCloudKeys: vi.fn() }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('../services/agent-client', () => ({ readAgentState: h.readAgentState }));
vi.mock('../setup/cloud-keys', () => ({ readCloudKeys: h.readCloudKeys }));
vi.mock('../../db', () => ({ getDb: vi.fn() }));

import { loginNeeded } from '../setup/contract';
import { readModelLogin } from '../setup/read-setup';

const CLOUD = { MADISON_MODE: 'cloud' };
type KeyState = { state: 'none' | 'set'; last4: string | null };
const none: KeyState = { state: 'none', last4: null };
const set: KeyState = { state: 'set', last4: 'abcd' };
const keysOf = (provider: 'claude' | 'codex' | 'gemini', keys: Record<string, KeyState>) => ({
  keys: { zernio: none, anthropic: none, openai: none, gemini: none, ...keys },
  model: { provider, model: null },
  canStore: true,
});

beforeEach(() => {
  h.readAgentState.mockReset();
  h.readCloudKeys.mockReset();
});

describe('readModelLogin in the cloud', () => {
  it('needs the Anthropic key on Claude, and is logged in once it is stored', async () => {
    h.readCloudKeys.mockResolvedValue(keysOf('claude', {}));
    const missing = await readModelLogin(CLOUD);
    expect(missing).toMatchObject({
      claude: { state: 'needed', kind: 'api_key' },
      model: { runtime: 'claude', needed: true },
      agentDown: false,
    });
    expect(loginNeeded(missing)).toBe(true);
    h.readCloudKeys.mockResolvedValue(keysOf('claude', { anthropic: set }));
    const ready = await readModelLogin(CLOUD);
    expect(ready.claude?.state).toBe('ok');
    expect(loginNeeded(ready)).toBe(false);
    expect(h.readAgentState).not.toHaveBeenCalled();
  });

  it("follows the chosen provider's key: OpenAI's on OpenAI, Gemini's on Gemini", async () => {
    h.readCloudKeys.mockResolvedValue(keysOf('codex', { anthropic: set }));
    const codex = await readModelLogin(CLOUD);
    expect(codex).toMatchObject({ claude: null, model: { runtime: 'codex', needed: true, signedIn: false } });
    expect(loginNeeded(codex)).toBe(true);
    h.readCloudKeys.mockResolvedValue(keysOf('gemini', { gemini: set }));
    const gemini = await readModelLogin(CLOUD);
    expect(gemini).toMatchObject({ model: { runtime: 'gemini', needed: false, signedIn: true, how: 'app_key' } });
    expect(loginNeeded(gemini)).toBe(false);
  });

  it('says nothing when the keys are not read: no step is held back, and no agent is called down', async () => {
    h.readCloudKeys.mockRejectedValue(new Error('no database'));
    const login = await readModelLogin(CLOUD);
    expect(login).toEqual({ claude: null, claudeCode: null, agentDown: false, agentHasKey: null });
    expect(loginNeeded(login)).toBe(false);
  });

  it('reads the agent service on one install', async () => {
    h.readAgentState.mockResolvedValue({
      login: { state: 'ok' },
      claudeCode: null,
      zernioKey: true,
      model: { runtime: 'claude', needed: false },
    });
    expect(await readModelLogin({ MADISON_AUTH: 'local' })).toMatchObject({ claude: { state: 'ok' }, agentHasKey: true });
    expect(h.readCloudKeys).not.toHaveBeenCalled();
  });
});
