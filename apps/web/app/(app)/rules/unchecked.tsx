'use client';

import type { ReactNode } from 'react';

import { ZERNIO_BOTH_FOR_ALERTS } from '@madison/core/madison/setup/cloud-keys-contract';
import type { UserRulesPage } from '@madison/core/madison/user-rules/contract';

import { NoticeBar } from '@/components/shell/NoticeBar';
import { EmptyState } from '@/components/ui/empty-state';
import { ListChecks } from '@/components/ui/icons';
import { Skeleton } from '@/components/ui/skeleton';

import { useWatchedAccounts } from '../platform';
import { AllowChanges } from '../settings/ZernioLoginField';
import { notWatched, OWNER_ALLOWS, ReadsOnly, SETTING_UP, useReadsOnly } from '../unwatched';
import { whyNoRules } from './why-no-rules';

/** `finding`: Madison has not found its own rules on an ad account yet. `empty`: in place of an empty list. `bar`: over a list with rules. */
interface Unchecked {
  finding: boolean;
  empty: ReactNode;
  bar: ReactNode;
}

const NOTHING: Unchecked = { finding: false, empty: null, bar: null };

/** How many rules are in no list yet. Madison makes its checks now, or finds them with its next check when it may only read. */
function laterText(unchecked: UserRulesPage['unchecked'], mayRead = false): string | null {
  const hidden = unchecked.reduce((count, { rules }) => count + rules, 0);
  if (hidden === 0) return null;
  const rules = hidden === 1 ? '1 rule in Zernio shows' : `${hidden} rules in Zernio show`;
  return `${rules} here ${mayRead ? "after Madison's next check" : 'when that is done'}.`;
}

/**
 * What the Rules page says of the ad accounts where no check of Madison's is on, in the words of Monitoring: Madison sets its checks up,
 * or it may only read in Zernio and an owner can change that here. The rules that Zernio has on an account where Madison has not found
 * its own yet are in no list, so their number is said.
 */
export function useUnchecked({ page, cloud }: { page: UserRulesPage | undefined; cloud: boolean }): Unchecked {
  const accounts = useWatchedAccounts();
  // `canPause` is false only when Zernio said that Madison may only read.
  const mayRead = page !== undefined && !page.canPause;
  const readsOnly = useReadsOnly({ enabled: cloud && mayRead });
  if (!page) return NOTHING;
  const { unchecked } = page;
  // The page says by itself that an ad account is not reached.
  const readOnlyBecause = page.notReached ? null : page.readOnlyBecause;
  const finding = unchecked.some(({ state }) => state === 'finding');
  const later = laterText(unchecked, mayRead);
  // What an empty list says of the rules that are on another connection.
  const message = [later, whyNoRules({ own: [], elsewhere: page.elsewhere })].filter(Boolean).join(' ') || undefined;
  const plainBar = readOnlyBecause ? <NoticeBar tone="neutral" title={readOnlyBecause} /> : null;

  if (mayRead) {
    if (readsOnly === 'asking') return { finding, empty: <Skeleton className="h-40 w-full" aria-label="Loading the rules" />, bar: null };
    const title = unchecked.length
      ? notWatched({
          accounts,
          platforms: [...new Set(unchecked.map(({ platform }) => platform))],
        })
      : null;
    if (readsOnly === 'no')
      return {
        finding,
        empty: title ? <Empty title={title} message={message} act={readOnlyBecause ? <p>{readOnlyBecause}</p> : null} /> : null,
        bar: plainBar,
      };
    return {
      finding,
      empty: title ? <Empty title={title} message={message} act={<ReadsOnly by={readsOnly} from="rules" />} /> : null,
      bar: (
        <NoticeBar
          tone="neutral"
          title={title ? `${title}.` : 'Madison can only read in Zernio.'}
          action={readsOnly === 'owner' ? <AllowChanges from="rules" size="sm" /> : undefined}
        >
          {[later, readsOnly === 'member' ? OWNER_ALLOWS : ZERNIO_BOTH_FOR_ALERTS].filter(Boolean).join(' ')}
        </NoticeBar>
      ),
    };
  }
  if (!finding) return { finding, empty: null, bar: plainBar };
  return {
    finding,
    empty: <Empty title={SETTING_UP} message={message} act={readOnlyBecause ? <p>{readOnlyBecause}</p> : null} />,
    bar: (
      <>
        <NoticeBar tone="neutral" title={`${SETTING_UP}.`} role="status">
          {later}
        </NoticeBar>
        {plainBar}
      </>
    ),
  };
}

function Empty({ title, message, act }: { title: string; message: string | undefined; act: ReactNode }) {
  return (
    <EmptyState
      size="section"
      icon={ListChecks}
      title={title}
      message={message}
      details={act ? <div className="max-w-sm text-center text-sm text-muted-foreground">{act}</div> : undefined}
    />
  );
}
