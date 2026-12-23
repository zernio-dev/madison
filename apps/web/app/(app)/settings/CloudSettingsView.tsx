'use client';

import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { ZERNIO_PRIVACY, ZERNIO_TERMS } from '@/libs/site-links';
import type { WorkspaceExit } from '@/libs/workspace-exit';

import { AgentTimePanel } from './AgentTimePanel';
import { AlertsBehindNotice } from './AlertsBehindNotice';
import { CheckTimesPanel } from './CheckTimesPanel';
import { CloudConnectionsPanel } from './CloudConnectionsPanel';
import { CloudKeysNotice } from './CloudKeysNotice';
import { CloudKeysPanels } from './CloudKeysPanels';
import { MemberNote } from './MemberNote';
import { MembersPanel } from './MembersPanel';
import { SettingsPanel } from './SettingsPanel';
import { WorkspaceExitPanel } from './WorkspaceExitPanel';
import { useWorkspacePeople } from './workspace-people';
import { ZernioConnectNotice } from './ZernioLoginField';

/**
 * Settings of a hosted workspace: the state of its connections, its checks, its members, its keys, and for an owner the way back to the set-up
 * steps, the export and the delete (`exit`, which the server gives to an owner only). A member first reads who the owner is (MemberNote):
 * the keys show their state only. What came of the way to Zernio stands over all: the person comes back to the top of the page.
 */
export function CloudSettingsView({ exit }: { exit: WorkspaceExit | null }) {
  const { data: people } = useWorkspacePeople();
  return (
    <div className="space-y-3">
      <ZernioConnectNotice />
      <MemberNote />
      <CloudKeysNotice />
      <CloudConnectionsPanel />
      <AlertsBehindNotice />
      <AgentTimePanel />
      <CheckTimesPanel />
      <MembersPanel />
      <CloudKeysPanels />
      {people?.you === 'owner' ? (
        <SettingsPanel
          title="Set up"
          action={
            <Button asChild size="sm" variant="outline">
              <Link href="/setup">Open the set-up</Link>
            </Button>
          }
        />
      ) : null}
      {exit ? <WorkspaceExitPanel exit={exit} /> : null}
      <p className="px-1 text-xs text-muted-foreground">
        Madison is a Zernio product:{' '}
        <a href={ZERNIO_TERMS} className="underline hover:text-foreground">
          Terms of Service
        </a>{' '}
        and{' '}
        <a href={ZERNIO_PRIVACY} className="underline hover:text-foreground">
          Privacy Policy
        </a>
        .
      </p>
    </div>
  );
}
