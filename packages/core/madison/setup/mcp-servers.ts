import { createHash } from 'node:crypto';
import {
  CUSTOM_LIMITS,
  type CustomProblem,
  type CustomServer,
  type CustomTool,
  customHeaders,
  customName,
  customToolInputs,
  customToolText,
  customUrl,
  isToolRule,
  readCustomTools,
  type RuledTool,
  type ToolRule,
  withRules,
} from '@madison/chat-tools';
import { newDatabaseId } from '../../api/database-id';
import { ErrorCodes } from '../../api/error-codes';
import { ApiError } from '../../api/errors';
import type { MadisonMcpServerRow } from '../../db/schema/madison-mcp-servers';
import { logger } from '../../logger';
import { activeWorkspaceId } from '../active-workspace';
import {
  changeMcpServer,
  deleteMcpServer,
  findMcpServerRow,
  insertMcpServer,
  listMcpServerRows,
  mcpSecretName,
} from '../repositories/mcp-servers.repository';
import { findSecret } from '../repositories/secrets.repository';
import { seal, sealKeys, SealError, type SealKeys, unseal } from '../secrets/seal';
import { tellAgentMcpServersChanged, testAgentMcpServer } from '../services/agent-client';
import type { MadisonDb } from '../types';
import { installKind } from '../install-mode';
import { MCP_PROBLEM_TEXT, type McpChange, type McpServerChange, type McpServerView } from './mcp-servers-contract';

/**
 * A person's own MCP servers, behind MADISON_CUSTOM_MCP=true and on a self-hosted install only. The web app keeps them; the agent service
 * is the one that connects to them (apps/server/src/custom-mcp.ts), also for the test before a save.
 *
 * The tools of a server are the copy of the last test, which runs when an owner adds the server, replaces its key or presses "Check again",
 * and at no other time. A tool that changed since the owner allowed it asks again (`withRules`).
 */

type Env = Record<string, string | undefined>;
type Db = () => MadisonDb;

export const customMcpOn = (env: Env = process.env): boolean => env.MADISON_CUSTOM_MCP === 'true' && installKind(env) === 'self-hosted';

/** What is sealed for one server. `kind` leaves room for a server that a person logs in to. */
interface Access {
  kind: 'headers';
  url: string;
  headers: Record<string, string>;
}

const refuse = (status: number, message: string, param?: string) =>
  new ApiError({
    code:
      status === 503
        ? ErrorCodes.TEMPORARILY_UNAVAILABLE
        : status === 404
          ? ErrorCodes.RESOURCE_NOT_FOUND
          : status === 409
            ? ErrorCodes.INVALID_RESOURCE_STATE
            : ErrorCodes.INVALID_FIELD_VALUE,
    status,
    message,
    ...(param ? { param } : {}),
  });

const purposeOf = (id: string) => `${activeWorkspaceId()}/${mcpSecretName(id)}`;

function keysOf(env: Env): SealKeys {
  let keys: SealKeys | null = null;
  try {
    keys = sealKeys(env);
  } catch (error) {
    if (!(error instanceof SealError)) throw error;
  }
  if (!keys) throw refuse(503, 'Madison can store no key: MADISON_SECRET_KEY is not set, or is not 64 characters 0-9 and a-f.');
  return keys;
}

/** An error of the database names the values of its query, so it goes no further. */
async function stored<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw refuse(503, 'Madison’s database did not take the change. Try again.');
  }
}

/** The address and headers of a server; null when they are gone, or sealed with another MADISON_SECRET_KEY. */
async function accessOf(db: MadisonDb, id: string, env: Env): Promise<Access | null> {
  const row = await findSecret(db, { workspaceId: activeWorkspaceId(), name: mcpSecretName(id) });
  if (!row) return null;
  try {
    const access = JSON.parse(unseal(row.sealed, { keys: keysOf(env), purpose: purposeOf(id) })) as Partial<Access> | null;
    return access?.kind === 'headers' && typeof access.url === 'string' && access.headers ? (access as Access) : null;
  } catch {
    return null;
  }
}

const LOST = 'Madison can no longer open the address and key of this server. Remove it, then add it again.';

const seenOf = (tool: CustomTool): string => createHash('sha256').update(customToolText(tool)).digest('hex');

const viewOf = (row: MadisonMcpServerRow, opens: boolean): McpServerView => ({
  id: row.id,
  name: row.name,
  host: row.host,
  enabled: row.enabled,
  hasKey: row.hasKey,
  ownNetwork: row.ownNetwork,
  tools: row.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputs: customToolInputs(tool.inputSchema),
    seen: seenOf(tool),
    rule: tool.rule,
  })),
  checkedAt: row.checkedAt.toISOString(),
  problem: opens ? (row.problem === null ? null : MCP_PROBLEM_TEXT[row.problem]) : LOST,
});

export async function listMcpServers(db: Db, env: Env = process.env): Promise<McpServerView[]> {
  const rows = await listMcpServerRows(db(), activeWorkspaceId());
  return Promise.all(rows.map(async (row) => viewOf(row, (await accessOf(db(), row.id, env)) !== null)));
}

/** The servers that are on, with their address and headers, for the agent service only. One that does not open is left out. */
export async function readMcpServersForAgent(db: Db, env: Env = process.env): Promise<CustomServer[]> {
  if (!customMcpOn(env)) return [];
  const rows = await listMcpServerRows(db(), activeWorkspaceId());
  const servers = await Promise.all(
    rows
      .filter((row) => row.enabled)
      .map(async ({ id, name, ownNetwork, tools }) => {
        const access = await accessOf(db(), id, env);
        return access ? [{ id, name, ownNetwork, tools, url: access.url, headers: access.headers }] : [];
      }),
  );
  return servers.flat();
}

const fieldsOf = (input: unknown): Record<string, unknown> =>
  input !== null && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};

function headersOf(input: Record<string, unknown>): Record<string, string> {
  const headers = customHeaders(input.key, input.headers);
  if (!headers) throw refuse(400, 'The key or a header cannot be sent. Check it for spaces and special characters.', 'key');
  return headers;
}

/** The server's tools as it lists them now. It throws what the person can do when it does not work. */
async function test(access: Access, ownNetwork: boolean) {
  const answer = await testAgentMcpServer({ url: access.url, headers: access.headers, ownNetwork });
  if (!answer.ok) return { problem: answer.problem, tools: null };
  // The service has checked them. Again here: what is stored is what this app read.
  const { tools } = readCustomTools(answer.tools.map((tool) => ({ ...tool, name: tool.remote })));
  return tools.length > 0 ? { problem: null, tools } : { problem: 'no_tools' as const, tools: null };
}

const problemError = (problem: CustomProblem) => refuse(422, MCP_PROBLEM_TEXT[problem], problem === 'refused_key' ? 'key' : 'url');

/** Tests a server, and keeps it when the test works. Each of its tools asks at first. */
export async function addMcpServer(db: Db, input: unknown, env: Env = process.env): Promise<McpServerChange> {
  const keys = keysOf(env);
  const fields = fieldsOf(input);
  const name = customName(fields.name);
  if (!name) throw refuse(400, 'Use a name of at most 20 letters and digits that starts with a letter.', 'name');
  const ownNetwork = fields.ownNetwork === true;
  const at = customUrl(fields.url, ownNetwork);
  if (!at) throw refuse(400, MCP_PROBLEM_TEXT.address, 'url');
  const access: Access = { kind: 'headers', url: at.url, headers: headersOf(fields) };
  const others = await listMcpServerRows(db(), activeWorkspaceId());
  if (others.some((other) => other.name === name)) throw nameTaken(name);
  if (others.length >= CUSTOM_LIMITS.servers) throw full();
  const { problem, tools } = await test(access, ownNetwork);
  if (!tools) throw problemError(problem);
  const id = newDatabaseId();
  const server = {
    id,
    name,
    host: at.host,
    hasKey: Object.keys(access.headers).length > 0,
    ownNetwork,
    tools: withRules(tools, []),
    checkedAt: new Date(),
  };
  const sealed = seal(JSON.stringify(access), { keys, purpose: purposeOf(id) });
  const end = await stored(insertMcpServer(db(), { workspaceId: activeWorkspaceId(), server, sealed }));
  if (end === 'taken') throw nameTaken(name);
  if (end === 'full') throw full();
  const { heard } = await tellAgentOfMcpServers();
  const row = { ...server, enabled: true, problem: null, workspaceId: '', createdAt: new Date(), updatedAt: new Date() };
  return { server: viewOf(row, true), heard };
}

const nameTaken = (name: string) => refuse(409, `There is a server with the name ${name}. Use another name.`, 'name');
const full = () => refuse(409, 'There is no room for one more server. Remove one first.');
const otherText = (tool: string) => refuse(409, `The server changed ${tool}, so it is not allowed. Read it, then choose Allow again.`);
const gone = () => refuse(404, 'This server is not there any more. Reload the page.');

/**
 * Turns a server on or off, or sets the rule of tools that it has (`rules`: tool name to rule). Allow counts only for the text that the owner
 * saw (`seen`: tool name to digest): a check can store another one while the question is open.
 */
export async function updateMcpServer(db: Db, id: string, input: unknown, env: Env = process.env): Promise<McpServerChange> {
  const { enabled, rules, seen } = fieldsOf(input);
  const saw = fieldsOf(seen);
  const wanted = Object.entries(fieldsOf(rules));
  const isRight = (enabled === undefined || typeof enabled === 'boolean') && wanted.every(([, rule]) => isToolRule(rule));
  if (!isRight || (enabled === undefined && wanted.length === 0)) throw refuse(400, 'Nothing to change.');
  const next = new Map(wanted as [string, ToolRule][]);
  const ruled = (tool: RuledTool): RuledTool => {
    const rule = next.get(tool.name) ?? tool.rule;
    if (rule === 'allow' && next.has(tool.name) && saw[tool.name] !== seenOf(tool)) throw otherText(tool.name);
    return { ...tool, rule };
  };
  const row = await stored(
    changeMcpServer(db(), { workspaceId: activeWorkspaceId(), id }, ({ tools }) => ({
      ...(typeof enabled === 'boolean' ? { enabled } : {}),
      ...(next.size > 0 ? { tools: tools.map(ruled) } : {}),
    })),
  );
  if (!row) throw gone();
  const { heard } = await tellAgentOfMcpServers();
  return { server: viewOf(row, (await accessOf(db(), id, env)) !== null), heard };
}

/**
 * Asks the server for its tools again; `replace`: with a new key or other headers, which are kept only when they work. The address stays: another
 * address is another server. A check that does not work keeps the tools of before and says why.
 */
export async function checkMcpServer(
  db: Db,
  id: string,
  { replace, env = process.env }: { replace?: unknown; env?: Env } = {},
): Promise<McpServerChange> {
  const keys = keysOf(env);
  const workspaceId = activeWorkspaceId();
  const known = await findMcpServerRow(db(), workspaceId, id);
  if (!known) throw gone();
  const old = await accessOf(db(), id, env);
  if (!old) throw refuse(409, LOST);
  const access: Access = replace === undefined ? old : { ...old, headers: headersOf(fieldsOf(replace)) };
  const { problem, tools } = await test(access, known.ownNetwork);
  if (!tools && replace !== undefined) throw problemError(problem);
  const row = await stored(
    changeMcpServer(
      db(),
      {
        workspaceId,
        id,
        ...(replace === undefined ? {} : { sealed: seal(JSON.stringify(access), { keys, purpose: purposeOf(id) }) }),
      },
      (now) => ({
        checkedAt: new Date(),
        problem,
        ...(replace === undefined ? {} : { hasKey: Object.keys(access.headers).length > 0 }),
        // The rules as they are now: an owner can have changed one during the test.
        ...(tools ? { tools: withRules(tools, now.tools) } : {}),
      }),
    ),
  );
  if (!row) throw gone();
  const { heard } = await tellAgentOfMcpServers();
  return { server: viewOf(row, true), heard };
}

export async function removeMcpServer(db: Db, id: string): Promise<McpChange> {
  if (!(await stored(deleteMcpServer(db(), { workspaceId: activeWorkspaceId(), id })))) throw gone();
  return tellAgentOfMcpServers();
}

/** For so long, a message that did not arrive is sent again. */
const TELL_AGAIN_MS = 5_000;

/**
 * Has the agent service take the servers as they are stored now. It also asks by itself every few minutes, so a change that it did not
 * hear of comes later: until then a server that is off or removed still works, and the page says so.
 */
export async function tellAgentOfMcpServers(): Promise<McpChange> {
  const until = Date.now() + TELL_AGAIN_MS;
  for (const wait of [250, 750, null]) {
    if (await tellAgentMcpServersChanged().catch(() => false)) return { heard: true };
    // A service that is slow to answer is not asked again: the person waits for this.
    if (wait === null || Date.now() > until) break;
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  logger.warn('[madison/setup] the agent service did not take the changed MCP servers');
  return { heard: false };
}
