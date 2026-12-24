'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';

import { CLOUD_KEY_LABELS, CLOUD_PROVIDER_KEYS, hasZernioAccess } from '@madison/core/madison/setup/cloud-keys-contract';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { keepAskedPage, takeAskedPage } from '@/libs/setup/after-setup';

import { useCloudKeys } from '../settings/cloud-keys-api';
import { MemberNote, ownersNamed } from '../settings/MemberNote';
import { useWorkspacePeople } from '../settings/workspace-people';
import { CANNOT_MAKE_ALERTS } from '../settings/ZernioLoginField';
import { OWNER_ALLOWS } from '../unwatched';

/** The owner finishes the set-up in another browser: this page asks the server again until then. */
const LOOK_AGAIN_MS = 15 * 1000;

/**
 * The set-up page of a member of a cloud workspace: not the steps, which only an owner presses. `waits`: the set-up is not finished, so
 * the app is closed. The page says who finishes it, and opens the app by itself after that (the page asked for, `asked`, else Monitoring).
 */
export function MemberSetup({ waits, asked = null }: { waits: boolean; asked?: string | null }) {
  const router = useRouter();
  const waited = useRef(waits);
  useEffect(() => keepAskedPage(asked), [asked]);
  useEffect(() => {
    if (waits) {
      const timer = setInterval(() => router.refresh(), LOOK_AGAIN_MS);
      return () => clearInterval(timer);
    }
    if (waited.current) {
      waited.current = false;
      router.replace(takeAskedPage());
    }
    return undefined;
  }, [waits, router]);
  return waits ? <OwnerFirst /> : <MemberStatus />;
}

function OwnerFirst() {
  const { data: people, isPending } = useWorkspacePeople();
  return (
    <div className="mx-auto w-full max-w-lg space-y-4 py-4">
      <h1 className="type-page-title">Madison is not ready yet</h1>
      {isPending ? (
        <Skeleton className="h-5 w-80 max-w-full" aria-label="Loading the owner" />
      ) : (
        <p className="type-body">{(people && ownersNamed(people)) || 'An owner of this workspace'} must finish the set-up first.</p>
      )}
    </div>
  );
}

/** Who the owner is, what of the set-up is there (Zernio and the model's key: set or not), and the way into the app. */
function MemberStatus() {
  const { data: keys } = useCloudKeys();
  const modelKey = keys ? CLOUD_PROVIDER_KEYS[keys.model.provider] : null;
  const rows =
    keys && modelKey
      ? [
          { label: keys.zernioLogin ? 'Zernio' : CLOUD_KEY_LABELS.zernio, set: hasZernioAccess(keys) },
          { label: CLOUD_KEY_LABELS[modelKey], set: keys.keys[modelKey].state === 'set' },
        ]
      : [];
  return (
    <div className="mx-auto w-full max-w-lg space-y-4 py-4">
      <h1 className="type-page-title">Set up Madison</h1>
      <MemberNote />
      {keys?.zernioLogin?.state === 'connected' && !keys.zernioLogin.mayWrite ? (
        <p className="text-sm text-foreground">
          {CANNOT_MAKE_ALERTS} {OWNER_ALLOWS}
        </p>
      ) : null}
      {rows.length > 0 ? (
        <Card padding="none" className="divide-y divide-border">
          {rows.map(({ label, set }) => (
            <div key={label} className="flex items-center justify-between gap-2 px-4 py-3 text-sm">
              <span>{label}</span>
              <Badge variant={set ? 'success' : 'neutral'}>{set ? 'Set' : 'Not yet'}</Badge>
            </div>
          ))}
        </Card>
      ) : null}
      <Button asChild size="sm">
        <Link href="/">Open Monitoring</Link>
      </Button>
    </div>
  );
}
