import { ApiError } from '@madison/core/api/errors';
import { logger } from '@madison/core/logger';
import { mcpAddressOn } from '@madison/core/madison/app-keys/app-keys';
import { isAppOpen } from '@madison/core/madison/setup/setup-gate';
import { reportError } from '@madison/errors';

import { readJsonBody, NO_STORE } from '@/libs/api/route';
import { takeAccountChanges } from '@/libs/setup/take-account-changes';

import { within } from './ask';
import { mcpCaller, type McpCaller } from './caller';
import { LIMITS, mcpLimits } from './limits';
import { answerMessage, type McpTool, RPC, rpcError, type ToolAnswer } from './protocol';
import { MADISON_MCP, plainFailure } from './tools';

/** From the start of the request on. Before the 60 seconds of Claude Code, so that the client hears why. */
const CALL_MS = 57_000;
const limits = mcpLimits();

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...NO_STORE, ...headers } });
const refuse = (status: number, message: string, headers?: Record<string, string>) =>
  reply(status, rpcError(null, RPC.request, message), headers);

async function runTool(tool: McpTool<McpCaller>, input: Record<string, unknown>, caller: McpCaller): Promise<ToolAnswer> {
  const failed = (data: string): ToolAnswer => ({ data, failed: true });
  // As every change in the app: first the set-up.
  if (!(await isAppOpen().catch(() => true))) return failed('Finish the set-up of Madison first.');
  const answer = await limits.alongside(caller.keyId, async () => {
    if (!tool.reads && !limits.takeQuestion(caller.keyId))
      return failed(`This key asked its ${LIMITS.questionsPerHour} questions of this hour. Ask later, or in Madison: ${caller.site}/chat`);
    try {
      return (
        (await within(caller.since + CALL_MS - Date.now(), tool.run(input, caller))) ??
        failed('Madison took too long. Try again in a minute.')
      );
    } catch (error) {
      const text = plainFailure(error);
      return failed(
        text ??
          reportError({
            where: `mcp/${tool.name}`,
            error,
            text: 'Something went wrong in Madison. Try again in a minute.',
            log: (line) => logger.error(line),
          }).text,
      );
    }
  });
  return answer ?? failed(`This key has ${LIMITS.atTheSameTime} calls that still run. Wait for one of them.`);
}

/**
 * The MCP address of a self-hosted Madison (`POST /mcp`), for a coding agent with a key of Settings. Off by default (MADISON_MCP_ADDRESS): then, and in
 * every other Madison, there is no such address. It looks at the switch, the address of the caller and the key before it reads anything else.
 */
export async function answerMcp(request: Request): Promise<Response> {
  if (!mcpAddressOn()) return reply(404, { error: 'Not found' });
  try {
    const caller = await mcpCaller(request.headers, limits);
    if ('status' in caller)
      return refuse(caller.status, caller.message, {
        ...(caller.status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {}),
        ...(caller.status === 429 ? { 'Retry-After': '60' } : {}),
      });
    // No stream and no session, so there is nothing to open or to end.
    if (request.method !== 'POST') return refuse(405, 'Send a POST', { Allow: 'POST' });
    if (!/^application\/json\s*(?:;|$)/i.test(request.headers.get('content-type') ?? '')) return refuse(415, 'Send application/json');
    const message = await readJsonBody(request);
    await takeAccountChanges();
    const answer = await answerMessage(message, MADISON_MCP, (tool, input) => runTool(tool, input, caller));
    return answer === null
      ? new Response(null, { status: 202, headers: NO_STORE })
      : reply('error' in answer && answer.id === null ? 400 : 200, answer);
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) return reply(error.status, rpcError(null, RPC.parse, error.message));
    const { text } = reportError({
      where: 'mcp',
      error,
      text: 'Something went wrong in Madison. Try again in a minute.',
      log: (line) => logger.error(line),
    });
    return refuse(500, text);
  }
}
