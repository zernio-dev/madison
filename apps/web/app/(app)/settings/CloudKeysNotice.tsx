'use client';

import Link from 'next/link';

import {
  CLOUD_KEY_PROVIDERS,
  CLOUD_PROVIDER_KEYS,
  CLOUD_PROVIDER_LABELS,
  type CloudKeyName,
  hasZernioAccess,
} from '@madison/core/madison/setup/cloud-keys-contract';

import { Button } from '@/components/ui/button';
import { NoticeBar } from '@/components/shell/NoticeBar';

import { useSetup } from '../setup/use-setup';
import { keyHref, useCloudKeys } from './cloud-keys-api';
import { ownersOf, useWorkspacePeople } from './workspace-people';

const listed = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/**
 * The owner's way to the missing key: the set-up while it is not done (its steps take the keys in order), else the key's field
 * in Settings. Asked only when a key is missing, so a workspace with its keys reads no set-up.
 */
function AddKey({ first }: { first: CloudKeyName }) {
  const { data: setup } = useSetup();
  const setupOpen = Boolean(setup?.story && setup.story.current !== 'done');
  return (
    <Button asChild size="sm" variant="outline">
      {setupOpen ? <Link href="/setup">Open the set-up</Link> : <Link href={keyHref(first)}>Add in Settings</Link>}
    </Button>
  );
}

/** Who does it, for a member: the owner by name when the workspace has one, as the member note of Settings says. */
export function WhoDoes({ what }: { what: string }) {
  const { data: people } = useWorkspacePeople();
  const owners = people?.members ? ownersOf(people) : [];
  const [owner] = owners.length === 1 ? owners : [];
  const who = owner
    ? owner.name
      ? `${owner.name} (${owner.email}), the owner of the workspace,`
      : `${owner.email}, the owner of the workspace,`
    : 'An owner of the workspace';
  return (
    <>
      {who} {what} in Settings.
    </>
  );
}

/**
 * Over Monitoring and Settings of a hosted workspace: Zernio is not there, or the key of the model that the owner chose (Claude by
 * default) is stored and does not open any more, so a chat or a job is refused. No key of a model at all is no fault: Monitoring says it
 * in its own bar (ModelNotice). The owner's button opens the set-up while it is not done, else that key's field. A member learns who adds it.
 */
export function CloudKeysNotice() {
  const { data: keys } = useCloudKeys();
  if (!keys) return null;
  const needed: CloudKeyName[] = ['zernio', CLOUD_PROVIDER_KEYS[keys.model.provider]];
  const missing = needed.filter((name) => (name === 'zernio' ? !hasZernioAccess(keys) : keys.keys[name].state === 'unreadable'));
  const [first] = missing;
  if (!first) return null;
  // Where Zernio is a connection and not a key, it goes first: the model's key is asked for after it.
  if (first === 'zernio' && keys.zernioLogin) {
    const ended = keys.zernioLogin.state === 'reconnect';
    const text = ended ? 'Your Zernio connection has ended, so Madison cannot read your ads.' : 'Madison needs Zernio to read your ads.';
    const connect = (
      <Button asChild size="sm" variant="outline">
        <Link href="/settings#zernio-login">{ended ? 'Connect again' : 'Connect Zernio'}</Link>
      </Button>
    );
    return (
      <NoticeBar tone="warning" title={text} action={keys.canChange ? connect : undefined}>
        {keys.canChange ? null : <WhoDoes what="connects it" />}
      </NoticeBar>
    );
  }
  const what = `your ${listed(missing.map((name) => CLOUD_KEY_PROVIDERS[name]))} API key${missing.length > 1 ? 's' : ''}`;
  const why =
    keys.model.provider === 'claude' || !missing.includes(CLOUD_PROVIDER_KEYS[keys.model.provider])
      ? 'before it can chat and run jobs.'
      : `before it can chat and run jobs on ${CLOUD_PROVIDER_LABELS[keys.model.provider]}.`;
  return keys.canChange ? (
    <NoticeBar tone="warning" title={`Madison needs ${what} ${why}`} action={<AddKey first={first} />} />
  ) : (
    <NoticeBar tone="warning" title={`Madison needs ${what} ${why}`}>
      <WhoDoes what={missing.length > 1 ? 'adds them' : 'adds it'} />
    </NoticeBar>
  );
}
