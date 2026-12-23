import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  cloud: false,
  readRuntimes: vi.fn(),
  readModelState: vi.fn(),
  hadModel: vi.fn(),
  requireAgentEndpoint: vi.fn(() => 'the agent'),
}));
vi.mock('../../db', () => ({ getDb: () => 'db' }));
vi.mock('../install-mode', () => ({ cloudMode: () => h.cloud }));
vi.mock('../chat/agent-backend', () => ({ agentBackend: () => ({ readRuntimes: h.readRuntimes }) }));
vi.mock('../services/agent-client', () => ({ requireAgentEndpoint: h.requireAgentEndpoint }));
vi.mock('../setup/had-model', () => ({ hadModel: h.hadModel }));
vi.mock('../setup/model-state', () => ({ readModelState: h.readModelState }));

import { requireModel } from '../services/require-model';
import { modelNeededOf } from '../setup/model-needed';

const refused = (input: { workspaceId: string; sessionId?: string }) =>
  requireModel(input).then(
    () => null,
    (error: unknown) => error as { status: number; message: string; details: unknown },
  );

beforeEach(() => {
  h.cloud = false;
  h.readRuntimes.mockReset();
  h.hadModel.mockReset().mockResolvedValue(false);
  h.readModelState.mockReset().mockResolvedValue('none');
});

describe('requireModel', () => {
  it('refuses only a clear "none", in words that a page can act on', async () => {
    const error = await refused({ workspaceId: 'ws' });
    expect(error).toMatchObject({ status: 409, message: 'Madison needs a model first. Choose one in Settings.' });
    expect(modelNeededOf(error?.details)).toEqual({ provider: null });
    expect(h.readModelState).toHaveBeenCalledWith('db', 'ws', { agent: 'the agent', limitMs: 2_000 });
    for (const state of ['ready', 'lost', 'unknown']) {
      h.readModelState.mockResolvedValue(state);
      expect(await refused({ workspaceId: 'ws' }), state).toBeNull();
    }
  });

  it('asks for the key of the provider that a hosted chat keeps, and for the chosen one in a chat with no turn yet', async () => {
    h.cloud = true;
    h.readRuntimes.mockResolvedValue({ runtime: 'claude', newChats: 'gemini' });
    const error = await refused({ workspaceId: 'ws', sessionId: 'chat' });
    expect(h.readModelState).toHaveBeenLastCalledWith('db', 'ws', { settings: process.env, provider: 'claude' });
    expect(error?.message).toBe('This chat needs your Anthropic API key. Add it in Settings.');
    expect(modelNeededOf(error?.details)).toEqual({ provider: 'claude' });
    h.readRuntimes.mockResolvedValue({ runtime: null, newChats: 'gemini' });
    expect(modelNeededOf((await refused({ workspaceId: 'ws', sessionId: 'chat' }))?.details)).toEqual({ provider: null });
    expect(h.readModelState).toHaveBeenLastCalledWith('db', 'ws', { settings: process.env });
  });

  it('holds nothing back when the chat cannot be read', async () => {
    h.cloud = true;
    h.readRuntimes.mockResolvedValue({ runtime: null, newChats: null });
    expect(await refused({ workspaceId: 'ws', sessionId: 'chat' })).toBeNull();
    expect(h.readModelState).not.toHaveBeenCalled();
  });

  it('does not wait for the agent service on an install that had a model', async () => {
    h.hadModel.mockResolvedValue(true);
    expect(await refused({ workspaceId: 'ws' })).toBeNull();
    expect(h.readModelState).not.toHaveBeenCalled();
  });

  it('leaves it to the work itself when no agent service is set', async () => {
    h.requireAgentEndpoint.mockImplementationOnce(() => {
      throw new Error('not set');
    });
    expect(await refused({ workspaceId: 'ws' })).toBeNull();
    expect(h.readModelState).not.toHaveBeenCalled();
  });

  it('is no other refusal', () => {
    expect(modelNeededOf(undefined)).toBeUndefined();
    expect(modelNeededOf({ reason: 'busy' })).toBeUndefined();
    expect(modelNeededOf({ reason: 'model_needed', provider: 'other' })).toEqual({ provider: null });
  });
});
