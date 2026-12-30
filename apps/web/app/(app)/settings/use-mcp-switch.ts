import { useMutation, useMutationState, useQueryClient } from '@tanstack/react-query';

import { toast } from '@/components/ui/sonner';

import { changeMcpServer, type McpServerView, readMcpServersAgain, showMcpServer } from './mcp-servers-api';

/** Turns one MCP server on or off for the whole workspace: in Settings and in the message box. */
export function useMcpSwitch(server: McpServerView) {
  const queryClient = useQueryClient();
  const mutationKey = ['madison-mcp-switch', server.id];
  const change = useMutation({
    mutationKey,
    mutationFn: (enabled: boolean) => changeMcpServer(server.id, { enabled }),
    onSuccess: (now) => showMcpServer(queryClient, now),
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : 'It was not saved. Try again.');
      void readMcpServersAgain(queryClient);
    },
  });
  // From the cache and not from `change`: a menu that closes and opens again during the change still shows it.
  const saving = useMutationState({
    filters: { mutationKey, status: 'pending' },
    select: ({ state }) => state.variables as boolean,
  }).at(-1);
  return { on: saving ?? server.enabled, saving: saving !== undefined, turn: change.mutate };
}
