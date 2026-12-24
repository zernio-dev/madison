'use client';

import Link from 'next/link';

import { accountsNeedAttention, loginNeeded, settingsNeedAttention } from '@madison/core/madison/setup/contract';

import { NoticeBar } from '@/components/shell/NoticeBar';
import { Button } from '@/components/ui/button';
import { StatusDot } from '@/components/ui/status-dot';

import { useAccessNeed } from '../settings/access-need';
import { AskOwner } from '../settings/CloudKeysNotice';
import { useWorkspacePeople } from '../settings/workspace-people';
import { useSetup } from './use-setup';

/**
 * Over the open app: something needs a person, with the page that has it. The key and the model come first: with no key that works no ad
 * account can be read. In the cloud the banner waits while a key is missing: the keys notice (CloudKeysNotice) says that one already.
 * Only an owner of a hosted workspace can repair a connection: a member learns who does it, and gets no button.
 */
export function SetupBanner() {
  const { data: setup } = useSetup();
  const need = useAccessNeed();
  const { data: people, isLoadingError } = useWorkspacePeople({ enabled: setup?.cloud === true && setup.attention });
  // The bar over the app (AccessBar) says it, with the button that repairs it.
  if (!setup?.attention || need) return null;
  const said = setup.cloud && (setup.zernio === 'no_key' || (loginNeeded(setup) && !setup.modelNone));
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
      <NoticeBar tone="warning" title="A connection of Madison does not work.">
        <AskOwner to="repair it" />
      </NoticeBar>
    );
  return (
    <NoticeBar
      tone="warning"
      title={page.text}
      action={
        repairs ? (
          <Button asChild size="sm" variant="outline">
            <Link href={page.href}>{page.open}</Link>
          </Button>
        ) : undefined
      }
    />
  );
}

const dot = <StatusDot tone="warning" aria-label="Needs attention" className="ml-auto" />;

/** The same for Settings, on every page: on its row of the account menu, on the avatar, and on the menu button of a phone. */
export function SetupBadge() {
  const { data: setup } = useSetup();
  return setup?.attention && settingsNeedAttention(setup) ? dot : null;
}

/** The same beside Ad accounts. With the menu folded to icons there is no room beside the word: it is on the corner of the icon. */
export function AccountsBadge() {
  const { data: setup } = useSetup();
  return setup?.attention && accountsNeedAttention(setup) ? (
    <StatusDot
      tone="warning"
      aria-label="Needs attention"
      className="ml-auto group-data-[collapsible=icon]:absolute group-data-[collapsible=icon]:top-1 group-data-[collapsible=icon]:right-1 group-data-[collapsible=icon]:size-2! group-data-[collapsible=icon]:rounded-full!"
    />
  ) : null;
}
