import { ApiError } from '../../api/errors';
import { ErrorCodes } from '../../api/error-codes';
import { getDb } from '../../db';
import type { AgentEndpoint } from '../agent-transport';
import { agentBackend } from '../chat/agent-backend';
import { cloudMode } from '../install-mode';
import { CLOUD_KEY_LABELS, CLOUD_PROVIDER_KEYS, type CloudProvider } from '../setup/cloud-keys-contract';
import { hadModel } from '../setup/had-model';
import { MODEL_NEEDED } from '../setup/model-needed';
import { readModelState } from '../setup/model-state';
import { requireAgentEndpoint } from './agent-client';

/** How long the work of a person waits for the agent service to say that there is no model. Without an answer it goes on. */
const ANSWER_LIMIT_MS = 2_000;

/** The provider of a hosted chat that has a turn already: it keeps it, whatever the workspace chose since. `unknown` when the chat cannot be read. */
async function providerOfChat(sessionId: string): Promise<CloudProvider | null | 'unknown'> {
  const { runtime, newChats } = await agentBackend().readRuntimes({ sessionId });
  return runtime ?? (newChats ? null : 'unknown');
}

/** The agent service of the settings. Null with none: then the work says what is missing, or goes on without it. */
function agentOfSettings(): AgentEndpoint | null {
  try {
    return requireAgentEndpoint();
  } catch {
    return null;
  }
}

/**
 * Refuses work that a person starts while Madison has no model, before anything is stored: the page then asks for the model
 * (`MODEL_NEEDED`). Only a clear "none" refuses. A login that was lost, and an answer that is not clear, go on as ever: the work itself
 * says what is wrong. `sessionId`: a message in this chat.
 */
export async function requireModel({ workspaceId, sessionId }: { workspaceId: string; sessionId?: string }): Promise<void> {
  const cloud = cloudMode();
  const provider = cloud && sessionId ? await providerOfChat(sessionId) : null;
  if (provider === 'unknown') return;
  const agent = cloud ? null : agentOfSettings();
  // Self-hosted: a Madison that had a model never gets this refusal, so it does not wait for the agent service here.
  if (!cloud && (!agent || (await hadModel(getDb, workspaceId)))) return;
  const from = agent ? { agent, limitMs: ANSWER_LIMIT_MS } : { settings: process.env, ...(provider ? { provider } : {}) };
  if ((await readModelState(getDb(), workspaceId, from)) !== 'none') return;
  throw new ApiError({
    code: ErrorCodes.INVALID_RESOURCE_STATE,
    status: 409,
    message: provider
      ? `This chat needs your ${CLOUD_KEY_LABELS[CLOUD_PROVIDER_KEYS[provider]]}. Add it in Settings.`
      : 'Madison needs a model first. Choose one in Settings.',
    details: { reason: MODEL_NEEDED, provider },
  });
}
