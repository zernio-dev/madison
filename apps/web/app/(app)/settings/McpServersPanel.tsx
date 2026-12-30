'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { ChevronRight, Plug, Plus } from '@/components/ui/icons';
import { ErrorMark } from '@/components/ui/marks';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

import { MCP_SERVERS_MAX, type McpServerView, useMcpServers } from './mcp-servers-api';
import { McpNotHeard } from './McpNotHeard';
import { McpServerDrawer } from './McpServerDrawer';
import { Problem } from './Problem';
import { SettingsPanel } from './SettingsPanel';
import { useMcpSwitch } from './use-mcp-switch';

function ServerRow({ server, onOpen }: { server: McpServerView; onOpen: () => void }) {
  const { on, saving, turn } = useMcpSwitch(server);
  return (
    <li className="flex items-center gap-3 pr-4">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-3 px-4 py-2.5 text-left outline-none hover:bg-accent focus-visible:bg-accent"
      >
        <Plug aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-foreground">{server.name}</span>
          <span className="block truncate text-xs text-muted-foreground">{server.host}</span>
          {server.problem ? (
            <span className="block break-words text-xs text-foreground">
              <ErrorMark />
              {server.problem}
            </span>
          ) : null}
        </span>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </button>
      <Switch aria-label={`Use ${server.name}`} checked={on} disabled={saving} onCheckedChange={(next) => turn(next)} />
    </li>
  );
}

/** The owner's own MCP servers (MADISON_CUSTOM_MCP). */
export function McpServersPanel() {
  const { data: servers, isPending, refetch } = useMcpServers();
  const [shown, setShown] = useState<string | null>(null);
  if (isPending) return <Skeleton className="h-10 w-full" aria-label="Loading the MCP servers" />;
  return (
    <>
      <SettingsPanel
        title="MCP servers"
        action={
          servers ? (
            <Button type="button" size="sm" variant="outline" disabled={servers.length >= MCP_SERVERS_MAX} onClick={() => setShown('new')}>
              <Plus />
              Add server
            </Button>
          ) : null
        }
      >
        {shown === null ? <McpNotHeard className="border-b border-border px-4 py-3" /> : null}
        {servers ? (
          servers.length > 0 ? (
            <ul className="divide-y divide-border">
              {servers.map((server) => (
                <ServerRow key={server.id} server={server} onOpen={() => setShown(server.id)} />
              ))}
            </ul>
          ) : null
        ) : (
          <div className="px-4 py-3">
            <Problem onRetry={() => void refetch()}>Madison couldn&apos;t read the MCP servers.</Problem>
          </div>
        )}
      </SettingsPanel>
      <McpServerDrawer shown={shown === 'new' ? 'new' : (servers?.find(({ id }) => id === shown) ?? null)} onShow={setShown} />
    </>
  );
}
