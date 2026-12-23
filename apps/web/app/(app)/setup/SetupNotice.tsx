'use client';

import Link from 'next/link';

import { accountsNeedAttention, loginNeeded, settingsNeedAttention } from '@madison/core/madison/setup/contract';

import { Callout } from '@/components/ui/callout';
import { Button } from '@/components/ui/button';
import { StatusDot } from '@/components/ui/status-dot';

import { WhoDoes } from '../settings/CloudKeysNotice';
import { useWorkspacePeople } from '../settings/workspace-people';
import { useSetup } from './use-setup';

/**
 * Over the open app: something needs a person, with the page that has it. The key and the model come first: with no key that works no ad
 * account can be read. In the cloud the banner waits while a key is missing: the keys notice (CloudKeysNotice) says that one already.
 * Only an owner of a hosted workspace can repair a connection: a member learns who does it, and gets no button.
 */
export function SetupBanner() {
  const { data: setup } = useSetup();
  const { data: people, isLoadingError } = useWorkspacePeople({ enabled: setup?.cloud === true && setup.attention });
  if (!setup?.attention) return null;
  const said = setup.cloud && (setup.zernio === 'no_key' || loginNeeded(setup));
  const chosen = setup.ads.some(({ customerId }) => customerId !== null);
  const page =
    settingsNeedAttention(setup) && !said
      ? setup.cloud
        ? { href: '/setup', open: 'Open the set-up', text: 'A connection of Madison needs your attention.' }
        : { href: '/settings', open: 'Open Settings', text: 'A connection of Madison needs your attention.' }
      : accountsNeedAttention(setup)
        ? {
            href: '/ad-accounts',
            open: 'Open Ad accounts',
            text: chosen ? 'An ad account of Madison needs your attention.' : 'No ad account is chosen yet.',
          }
        : null;
  if (!page) return null;
  // In the cloud the button to the set-up shows only once the person is known as an owner: a member never sees it come and go. Where the
  // people cannot be read it shows too: an owner is not left without it, and the set-up of a member says who does it.
  const repairs = page.href !== '/setup' || people?.you === 'owner' || isLoadingError;
  if (!repairs && people)
    return (
      <Callout tone="warning" className="mb-3">
        A connection of Madison does not work. <WhoDoes what="repairs it" />
      </Callout>
    );
  return (
    <Callout
      tone="warning"
      className="mb-3"
      action={
        repairs ? (
          <Button asChild size="sm" variant="outline">
            <Link href={page.href}>{page.open}</Link>
          </Button>
        ) : undefined
      }
    >
      {page.text}
    </Callout>
  );
}

const dot = <StatusDot tone="warning" aria-label="Needs attention" className="ml-auto" />;

/** The same for Settings, on every page: on its row of the account menu, on the avatar, and on the menu button of a phone. */
export function SetupBadge() {
  const { data: setup } = useSetup();
  return setup?.attention && settingsNeedAttention(setup) ? dot : null;
}

/** The same beside Ad accounts. */
export function AccountsBadge() {
  const { data: setup } = useSetup();
  return setup?.attention && accountsNeedAttention(setup) ? dot : null;
}
