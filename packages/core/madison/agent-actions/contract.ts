import { z, type ZodError } from 'zod';
import { isValidObjectId } from '../../api/database-id';
import { ApiError } from '../../api/errors';
import { ErrorCodes } from '../../api/error-codes';
import type { Later } from '../chat/send-message';

/**
 * What madison-agentd may do in a chat on the staff member's behalf, through `POST /api/internal/madison/agent-actions`.
 * Each tool has one handler (`HANDLERS` in `run-agent-action.ts`); a new tool adds its name here and its handler there.
 */
const AGENT_ACTION_TOOLS = [
  'list_routines',
  'read_records',
  'create_routine',
  'edit_routine',
  'edit_alert',
  'launch_chat',
  'delete_routine',
  'delete_chat',
  'delete_alert',
] as const;
export type AgentActionTool = (typeof AGENT_ACTION_TOOLS)[number];
/** The tools that change something: each needs a staff Allow on its card, and is refused in a scheduled, unattended run. */
export const AGENT_ACTION_WRITES: readonly AgentActionTool[] = [
  'create_routine',
  'edit_routine',
  'edit_alert',
  'launch_chat',
  'delete_routine',
  'delete_chat',
  'delete_alert',
];

const objectId = (what: string) => z.string().refine(isValidObjectId, { error: `Invalid ${what} format` });

/**
 * The body madison-agentd posts: the chat the tool was called in, the seq of the message the turn answers, the tool,
 * and the tool's own input, checked by its handler. Who the agent acts for is not in it: the web app reads that from
 * the message stored at that seq in its own database.
 */
export const agentActionRequestSchema = z.object({
  sessionId: objectId('sessionId'),
  messageSeq: z.number().int().positive().nullable().optional(),
  /** The event with the words that the turn follows, when it is not that message: a card answered in words after it. */
  wordsSeq: z.number().int().positive().nullable().optional(),
  /** The tool_use id of the call: a write must match the staff approval recorded for it. */
  toolUseId: z.string().min(1).max(128).optional(),
  tool: z.enum(AGENT_ACTION_TOOLS),
  input: z.record(z.string(), z.unknown()).optional().default({}),
});
export type AgentActionRequest = z.infer<typeof agentActionRequestSchema>;

/** Who the agent acts for: the staff member whose words the turn follows (else the chat's owner), in the chat's workspace. */
export interface AgentActionCaller {
  workspaceId: string;
  sessionId: string;
  staffEmail: string;
  /** The chat's owner, for the audit line when someone else wrote in the chat. */
  ownerEmail: string;
  /** For a write: the staff member who clicked Allow on its card. */
  approvedBy?: string;
  /** The route's way to work on after its answer. */
  later?: Later;
  /** How long launch_chat may take to open its chat and send the first message; absent, LAUNCH_DEADLINE_MS (chats.ts). */
  launchMs?: number;
}

/** What a handler did: the answer for the agent and, for a write, the audit's target and the fields before and after. */
export interface AgentActionOutcome {
  result: unknown;
  change?: { target: string; before: unknown; after: unknown };
}

export type AgentActionHandler = (args: { caller: AgentActionCaller; input: Record<string, unknown> }) => Promise<AgentActionOutcome>;

/**
 * Every issue zod found, as one 400 the agent can act on in a single retry: `path: message; path: message`.
 * The staff routes name only the first issue, for a form field; the agent has no form.
 */
function agentInputError(error: ZodError): ApiError {
  const message = error.issues
    .map((issue) => (issue.path.length ? `${issue.path.map(String).join('.')}: ${issue.message}` : issue.message))
    .join('; ');
  const param = error.issues[0]?.path.map(String).join('.') || undefined;
  return new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, message: message || 'Invalid input', param });
}

export function parseAgentInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw agentInputError(parsed.error);
  return parsed.data;
}

export const agentObjectId = objectId;
