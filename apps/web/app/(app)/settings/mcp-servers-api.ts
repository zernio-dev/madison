import { type QueryClient, useQuery } from '@tanstack/react-query';

import type { McpChange, McpServerChange, McpServerView } from '@madison/core/madison/setup/mcp-servers-contract';

import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { failedRequest } from '@/libs/failed-request';
import { timedFetch } from '@/libs/timed-fetch';

import { getJson } from '../paged-list';

export type { McpServerChange, McpServerView };
export type ToolRule = McpServerView['tools'][number]['rule'];

/** The service takes no more. */
export const MCP_SERVERS_MAX = 10;

const MCP_SERVERS_KEY = ['madison-mcp-servers'];
const PATH = '/api/mcp-servers';

export const useMcpServers = () =>
  useQuery({
    queryKey: MCP_SERVERS_KEY,
    queryFn: async () => (await getJson<{ servers: McpServerView[] }>(PATH)).servers,
    retry: false,
  });

const HEARD_KEY = ['madison-mcp-servers-heard'];
/** False after a change that the agent service did not take: it works as before for some minutes. */
export const useAgentHeard = (): boolean =>
  useQuery({ queryKey: HEARD_KEY, queryFn: () => true, initialData: true, enabled: false, staleTime: Infinity, gcTime: Infinity }).data;
export const setAgentHeard = (client: QueryClient, { heard }: McpChange) => client.setQueryData(HEARD_KEY, heard);

/** Puts a server from an answer in the list, or takes one out of it. */
export function showMcpServer(client: QueryClient, { server, heard }: McpServerChange): void {
  setAgentHeard(client, { heard });
  client.setQueryData<McpServerView[]>(MCP_SERVERS_KEY, (servers = []) =>
    [...servers.filter(({ id }) => id !== server.id), server].sort((a, b) => a.name.localeCompare(b.name)),
  );
}
export function hideMcpServer(client: QueryClient, id: string, change: McpChange): void {
  setAgentHeard(client, change);
  client.setQueryData<McpServerView[]>(MCP_SERVERS_KEY, (servers = []) => servers.filter((server) => server.id !== id));
}
/** After a request with no answer: it can still be done. */
export const readMcpServersAgain = (client: QueryClient) => client.invalidateQueries({ queryKey: MCP_SERVERS_KEY });

async function send<T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const response = await timedFetch(`${PATH}${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error((await failedRequest(response, { writes: true })).message);
  return response.json() as Promise<T>;
}

export interface McpAccess {
  key: string;
  headers: Record<string, string>;
}

export const addMcpServer = (server: McpAccess & { name: string; url: string; ownNetwork: boolean }) =>
  send<McpServerChange>('POST', '', server);
export const changeMcpServer = (
  id: string,
  change: { enabled?: boolean; rules?: Record<string, ToolRule>; seen?: Record<string, string> },
) => send<McpServerChange>('PATCH', `/${id}`, change);
export const checkMcpServer = (id: string) => send<McpServerChange>('POST', `/${id}/check`);
export const replaceMcpKey = (id: string, access: McpAccess) => send<McpServerChange>('PUT', `/${id}/key`, access);
export const removeMcpServer = (id: string) => send<McpChange>('DELETE', `/${id}`);
export const tellAgentAgain = () => send<McpChange>('POST', '/tell');
