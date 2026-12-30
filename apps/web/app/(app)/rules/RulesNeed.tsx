'use client';

import { EmptyState } from '@/components/ui/empty-state';
import { ListChecks } from '@/components/ui/icons';

import { useZernioLogin } from '../settings/cloud-keys-api';
import { useWorkspacePeople } from '../settings/workspace-people';

const NEEDS = {
  key: {
    title: 'Rules need your Zernio API key',
    byOwner: 'The owner of the workspace adds it in the set-up.',
    action: 'Open the set-up',
    href: '/setup',
  },
  connection: {
    title: 'Rules need Zernio',
    byOwner: 'The owner of the workspace connects it in the set-up.',
    action: 'Open the set-up',
    href: '/setup',
  },
  account: {
    title: 'No ad account is connected yet',
    byOwner: 'The owner of the workspace connects one.',
    action: 'Connect an ad account',
    href: '/ad-accounts',
  },
} as const;

/**
 * The Rules page of a workspace with no Zernio key or connection, or with no ad account: there is nothing to show yet. The person who sets Madison
 * up gets the one button that goes there; a member of a hosted workspace learns that an owner does it.
 */
export function RulesNeed({ what, cloud }: { what: 'key' | 'account'; cloud: boolean }) {
  const { data: people } = useWorkspacePeople({ enabled: cloud });
  // In the cloud the button shows only once the person is known as an owner: a member never sees it come and go.
  const owner = !cloud || people?.you === 'owner';
  const member = cloud && people !== undefined && people.you !== 'owner';
  // Only a hosted workspace that cannot connect Zernio works with a key.
  const connects = useZernioLogin(cloud) !== undefined;
  const { title, byOwner, action, href } = NEEDS[what === 'key' && (connects || !cloud) ? 'connection' : what];
  return (
    <main className="flex flex-col gap-(--size-page-gutter) text-foreground">
      <EmptyState
        size="section"
        icon={ListChecks}
        title={title}
        message={member ? byOwner : undefined}
        action={owner ? { label: action, href } : undefined}
      />
    </main>
  );
}
