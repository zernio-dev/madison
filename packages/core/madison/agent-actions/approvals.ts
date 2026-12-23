import { createHash } from 'node:crypto';
import { storable } from '@madison/chat-tools';
import { getDb } from '@madison/core/db';
import { logger } from '@madison/core/logger';
import { ApiError } from '../../api/errors';
import { ErrorCodes } from '../../api/error-codes';
import {
  deleteUnusedAgentApproval,
  findAgentApproval,
  insertAgentApproval,
  useAgentApproval,
} from '../repositories/agent-approvals.repository';
import { type AgentOpenRequest, getAgentOpenRequests } from '../services/agent-client';
import { AGENT_ACTION_WRITES, type AgentActionTool } from './contract';

/**
 * Staff approval of Madison's writes (routines, alerts, chats), kept by the web app itself. madison-agentd shows a card for each
 * write; when a staff member clicks Allow, the staff-authenticated respond route records the approval here (the chat,
 * the tool call, the tool, a hash of its input and who approved) before madison-agentd hears the answer. The internal
 * agent-actions route then runs a write only by using up a matching approval. So a caller that has only the agent's
 * callback token cannot write without a person's Allow on that exact call.
 */

/** An approval not used within this time no longer counts: the write follows the click within seconds. */
export const AGENT_APPROVAL_TTL_MS = 15 * 60_000;

const MADISON_TOOL_PREFIX = 'mcp__madison__';

/** Key order and absent keys do not change the hash; any value does. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

/** sha256 of a tool input as canonical JSON, in the form the app stores: a card that comes from the database matches its call. */
export function hashAgentInput(input: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical(storable(input ?? {}))))
    .digest('hex');
}

/** The write tool a card asks about (`mcp__madison__edit_routine` → `edit_routine`); null for anything else. */
function agentWriteToolOf(toolName: string | undefined): AgentActionTool | null {
  if (!toolName?.startsWith(MADISON_TOOL_PREFIX)) return null;
  const name = toolName.slice(MADISON_TOOL_PREFIX.length);
  return (AGENT_ACTION_WRITES as readonly string[]).includes(name) ? (name as AgentActionTool) : null;
}

/** The open card for `requestId` when it asks about one of Madison's writes; null for any other card, or none. */
async function openWriteCard(
  sessionId: string,
  requestId: string,
): Promise<((AgentOpenRequest & { toolUseId: string }) & { tool: AgentActionTool }) | null> {
  const request = (await getAgentOpenRequests({ sessionId })).find((open) => open.requestId === requestId);
  const tool = request?.kind === 'permission' ? agentWriteToolOf(request.toolName) : null;
  return request && tool && request.toolUseId ? { ...request, toolUseId: request.toolUseId, tool } : null;
}

/** The approval a respond call recorded, so it can be withdrawn if the answer does not reach madison-agentd. */
export interface RecordedAgentApproval {
  workspaceId: string;
  sessionId: string;
  toolUseId: string;
}

/**
 * Called by the staff respond route for an Allow, before the answer goes to madison-agentd. Reads the card from
 * madison-agentd and, when it asks about one of Madison's writes, records an approval for its input. That input must
 * be the one the staff member's card showed (`shownInput`), else 409 and nothing is recorded: a card changed behind
 * the staff member's back is not what they approved. Null when the card is not such a write, or when an earlier click
 * already recorded it: only the click that recorded an approval may withdraw it.
 */
export async function recordAgentApproval({
  workspaceId,
  sessionId,
  requestId,
  approvedBy,
  shownInput,
  now = new Date(),
}: {
  workspaceId: string;
  sessionId: string;
  requestId: string;
  approvedBy: string;
  shownInput: unknown;
  now?: Date;
}): Promise<RecordedAgentApproval | null> {
  const card = await openWriteCard(sessionId, requestId);
  if (!card) return null;
  const inputHash = hashAgentInput(card.input);
  if (shownInput === undefined || hashAgentInput(shownInput) !== inputHash) {
    logger.warn('[madison/agent-actions] approval refused', {
      tool: card.tool,
      sessionId,
      workspaceId,
      toolUseId: card.toolUseId,
      approvedBy,
      reason: 'card input differs from what was shown',
    });
    throw new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: 'This card no longer matches what Madison asked: reload the chat and look at it again',
    });
  }
  const inserted = await insertAgentApproval(getDb(), {
    workspaceId,
    sessionId,
    toolUseId: card.toolUseId,
    toolName: card.tool,
    inputHash,
    approvedBy,
    approvedAt: now,
  });
  if (!inserted) return null;
  logger.info('[madison/agent-actions] approved', { tool: card.tool, sessionId, workspaceId, toolUseId: card.toolUseId, approvedBy });
  return { workspaceId, sessionId, toolUseId: card.toolUseId };
}

/** Withdraws an approval that is not used yet: its Allow did not reach madison-agentd. */
export async function withdrawAgentApproval(approval: RecordedAgentApproval): Promise<void> {
  await deleteUnusedAgentApproval(getDb(), approval);
  logger.info('[madison/agent-actions] approval withdrawn', { ...approval });
}

/**
 * Called by the staff respond route for a Deny: withdraws any unused approval for that card's call (an earlier Allow
 * whose answer never reached madison-agentd), so a Deny always wins.
 */
export async function withdrawAgentApprovalForRequest({
  workspaceId,
  sessionId,
  requestId,
}: {
  workspaceId: string;
  sessionId: string;
  requestId: string;
}): Promise<void> {
  const card = await openWriteCard(sessionId, requestId);
  if (card) await withdrawAgentApproval({ workspaceId, sessionId, toolUseId: card.toolUseId });
}

const notApproved = (message: string) => new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message });

/**
 * Uses up the approval for one write: same chat, same tool call, same tool, same input, unused and recent. Returns
 * who approved it. Throws 403 otherwise, saying why, so the agent knows to ask again rather than retry.
 */
export async function claimAgentApproval({
  workspaceId,
  sessionId,
  toolUseId,
  tool,
  input,
  now = new Date(),
}: {
  workspaceId: string;
  sessionId: string;
  toolUseId: string | undefined;
  tool: AgentActionTool;
  input: unknown;
  now?: Date;
}): Promise<string> {
  if (!toolUseId) throw notApproved(`${tool} needs a staff approval, and the call names no tool call to match it to`);
  const db = getDb();
  const inputHash = hashAgentInput(input);
  const approvedAfter = new Date(now.getTime() - AGENT_APPROVAL_TTL_MS);
  const used = await useAgentApproval(db, { workspaceId, sessionId, toolUseId, toolName: tool, inputHash, approvedAfter, now });
  if (used) return used.approvedBy;
  const found = await findAgentApproval(db, { workspaceId, sessionId, toolUseId });
  if (!found) throw notApproved(`No staff member approved this ${tool} call on its card`);
  if (found.usedAt) throw notApproved(`The staff approval for this ${tool} call was already used`);
  if (found.toolName !== tool || found.inputHash !== inputHash)
    throw notApproved(`This ${tool} call is not the one staff approved: its tool or input changed`);
  throw notApproved(`The staff approval for this ${tool} call is older than ${AGENT_APPROVAL_TTL_MS / 60_000} minutes`);
}
