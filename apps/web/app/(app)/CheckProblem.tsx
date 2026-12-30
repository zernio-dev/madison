'use client';

import Link from 'next/link';
import type { SweepKind } from '@madison/core/madison';
import { type CheckRefusal, checkRefusalOf } from '@madison/core/madison/services/check-refusal';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { ErrorBanner } from './paged-list';
import { useWorkspacePeople } from './settings/workspace-people';

/** Why a check that a person started gave no result. `reason`: the one thing that a person can do about it. */
export interface CheckProblem {
  kind: SweepKind;
  message: string;
  reason?: CheckRefusal;
}

export const checkProblemOf = (kind: SweepKind, error: Error): CheckProblem => ({
  kind,
  message: error.message,
  reason: checkRefusalOf((error as { details?: unknown }).details),
});

/** Where a person does what is missing, and who does it when that is not this person. */
const WAYS: Partial<Record<CheckRefusal, { href: string; text: string; byOwner: string }>> = {
  'no-account': { href: '/ad-accounts', text: 'Choose ad account', byOwner: 'The owner of the workspace connects one.' },
  'no-key': { href: '/settings#keys', text: 'Add AI key', byOwner: 'The owner adds it in Settings.' },
};

/** An alert only for a check that failed: one that ran often enough, or that waits for a person, is no fault. */
export function CheckProblemNotice({ problem, cloud, onRetry }: { problem: CheckProblem; cloud: boolean; onRetry: () => void }) {
  const { reason, message } = problem;
  const way = reason && WAYS[reason];
  const { data: people, isLoadingError } = useWorkspacePeople({ enabled: cloud && way !== undefined });
  if (!way && reason !== 'ran-enough' && reason !== 'off')
    return <ErrorBanner message={message} onRetry={reason === 'again' ? onRetry : undefined} />;
  // In the cloud the button shows only once the person is known as an owner: a member never sees it come and go. Where the people cannot
  // be read it shows too, so an owner is not left without it.
  const isOwner = !cloud || people?.you === 'owner' || isLoadingError;
  const isMember = cloud && people !== undefined && people.you !== 'owner';
  return (
    <Callout
      role="status"
      action={
        way && isOwner ? (
          <Button asChild size="sm" variant="outline">
            <Link href={way.href}>{way.text}</Link>
          </Button>
        ) : undefined
      }
    >
      {way && isMember ? `${message.replace(' Choose one.', '')} ${way.byOwner}` : message}
    </Callout>
  );
}
