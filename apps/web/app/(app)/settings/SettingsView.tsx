'use client';

import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { RefreshCw } from '@/components/ui/icons';
import { Skeleton } from '@/components/ui/skeleton';

import { Connections } from '../setup/Connections';
import { useSetup } from '../setup/use-setup';
import { UpdateSwitch } from '../updates/UpdateSwitch';
import { AppKeysPanel } from './AppKeysPanel';
import { McpServersPanel } from './McpServersPanel';
import { Problem } from './Problem';
import { SettingsPanel } from './SettingsPanel';

/** The model and the Zernio key of this Madison, with their health; the way back to the set-up steps. The ad accounts have their own page. `mcpServers`: the owner may add their own. `apps`: other programs may talk to it with a key. */
export function SettingsView({ mcpServers = false, apps = false }: { mcpServers?: boolean; apps?: boolean }) {
  const { data: setup, isPending, isFetching, refetch } = useSetup({ showsSteps: true });
  if (isPending) return <Skeleton className="h-64 w-full" aria-label="Loading the connections" />;
  return (
    <div className="space-y-3">
      {setup ? (
        <SettingsPanel
          title="Connections"
          action={
            <Button type="button" size="sm" variant="outline" disabled={isFetching} onClick={() => void refetch()}>
              <RefreshCw />
              {isFetching ? 'Checking…' : 'Check again'}
            </Button>
          }
        >
          <Connections setup={setup} />
        </SettingsPanel>
      ) : (
        <SettingsPanel title="Connections">
          <div className="px-4 py-3">
            <Problem onRetry={() => void refetch()}>Madison couldn&apos;t read its connections.</Problem>
          </div>
        </SettingsPanel>
      )}
      {mcpServers ? <McpServersPanel /> : null}
      {apps ? <AppKeysPanel /> : null}
      <SettingsPanel
        title="Set up"
        action={
          <Button asChild size="sm" variant="outline">
            <Link href="/setup">Open the set-up</Link>
          </Button>
        }
      />
      <UpdateSwitch />
    </div>
  );
}
