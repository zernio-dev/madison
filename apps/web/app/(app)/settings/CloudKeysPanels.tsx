'use client';

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import {
  CLOUD_KEY_NAMES,
  CLOUD_PROVIDER_KEYS,
  type CloudKeyName,
  type CloudKeys,
  type ModelKeyName,
} from '@madison/core/madison/setup/cloud-keys-contract';

import { Skeleton } from '@/components/ui/skeleton';

import type { StateText } from '../setup/connection-text';
import { SETUP_KEY } from '../setup/use-setup';
import { CloudKeyRow } from './CloudKeyRow';
import { CLOUD_KEYS_KEY, useCloudKeys } from './cloud-keys-api';
import { CloudModelChoice } from './CloudModelChoice';
import { cloudZernioText, modelKeyState, usesZernioKey } from './connection-states';
import { Problem } from './Problem';
import { SettingsPanel } from './SettingsPanel';
import { useKeysFollowSetup, useZernioAnswer } from './use-zernio-answer';
import { ZernioRow } from './ZernioRow';

const OWNER_ONLY = 'Only the owner of the workspace can change these.';
const IN_USE: StateText = { label: 'In use', variant: 'success', help: null };
const NOT_USED: StateText = { label: 'Not used', variant: 'neutral', help: null };

/** The state of a model key: the one in use, or one that is only there. A provider that nothing runs on needs no key. */
function modelKeyText({ keys, model }: CloudKeys, name: ModelKeyName): StateText {
  const text = modelKeyState(keys[name]);
  if (keys[name].lastCall) return text;
  if (name === CLOUD_PROVIDER_KEYS[model.provider]) return keys[name].state === 'set' ? IN_USE : text;
  return keys[name].state === 'none' ? { ...text, variant: 'neutral' } : text;
}

/** Which Zernio login or key the workspace works with, to see that it is another one. */
const zernioInUse = (keys: CloudKeys) => JSON.stringify([usesZernioKey(keys) ? keys.keys.zernio.state : null, keys.zernioLogin?.state]);

/** The key that a link of Madison names (`/settings#key-openai`), which lands on its open field. */
const keyIn = (hash: string): CloudKeyName | null => CLOUD_KEY_NAMES.find((name) => hash === `#key-${name}`) ?? null;

/**
 * The one key field that is open. A link to a key opens it, also a link on this page: the router changes the address without telling
 * the page, and a second press on the same link changes nothing there, so the press itself counts.
 */
function useOpenKey() {
  const [open, setOpen] = useState<CloudKeyName | null>(null);
  useEffect(() => {
    const follow = (hash: string) => {
      const name = keyIn(hash);
      if (name) setOpen(name);
    };
    const moved = () => follow(window.location.hash);
    const pressed = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a') : null;
      const newTab = event.metaKey || event.ctrlKey || event.shiftKey;
      if (link && !newTab && link.pathname === window.location.pathname) follow(link.hash);
    };
    moved();
    window.addEventListener('hashchange', moved);
    document.addEventListener('click', pressed);
    return () => {
      window.removeEventListener('hashchange', moved);
      document.removeEventListener('click', pressed);
    };
  }, []);
  return [open, setOpen] as const;
}

/**
 * Where an owner changes what a hosted workspace works with, in Settings (CLOUDKEYS): the Zernio login (or the API key), the model that chats and
 * jobs run on, and the API keys of the model providers. Every member sees the states. Each key has the id `key-<name>`, and the Zernio
 * login `zernio-login`: the links of Madison land on them. "Connections" at the top of the page shows the same states with the way here.
 */
export function CloudKeysPanels() {
  const queryClient = useQueryClient();
  const { data: keys, isPending, refetch } = useCloudKeys();
  const { setup, reading, changed: zernioChanged } = useZernioAnswer();
  useKeysFollowSetup();
  const [open, setOpen] = useOpenKey();
  // The browser looked for the part of the address before the keys were there.
  const loaded = keys !== undefined;
  useEffect(() => {
    const { hash } = window.location;
    if (!loaded || !/^#(zernio-login|key-[a-z]+)$/.test(hash)) return;
    // There is no row of a Zernio key beside a login that works: its place is the row of the login.
    const place = document.getElementById(hash.slice(1)) ?? (hash === '#key-zernio' ? document.getElementById('zernio-login') : null);
    place?.scrollIntoView?.({ block: 'center' });
  }, [loaded]);
  // A key also changes the set-up (its steps, and whether the Rules page has a Zernio key): it is read again, as the set-up's own step does.
  const changed = async (next: CloudKeys) => {
    // Not after a change of a Zernio key that nothing works with: what Zernio said is about the login then.
    if (keys && zernioInUse(keys) !== zernioInUse(next)) zernioChanged();
    // A read that began before the change would put the old state back.
    await Promise.all([CLOUD_KEYS_KEY, SETUP_KEY].map((queryKey) => queryClient.cancelQueries({ queryKey })));
    queryClient.setQueryData(CLOUD_KEYS_KEY, next);
    void queryClient.invalidateQueries({ queryKey: SETUP_KEY });
  };
  const savedZernio = (next: CloudKeys) => {
    // Another key has the same state as the one before.
    if (usesZernioKey(next)) zernioChanged();
    return changed(next);
  };
  const zernioText = (all: CloudKeys) => cloudZernioText(all, setup, reading);
  const ownerNote = keys && !keys.canChange ? OWNER_ONLY : null;
  const row = (name: CloudKeyName, all: CloudKeys, text?: StateText) => (
    <CloudKeyRow
      key={name}
      name={name}
      keys={all}
      text={text}
      open={open === name}
      onOpen={() => setOpen(name)}
      // A save that ends closes its own field only: another one can be open by then.
      onClose={() => setOpen((now) => (now === name ? null : now))}
      onChange={name === 'zernio' ? savedZernio : changed}
    />
  );

  /** The Zernio key: the only way without a login, else there only when one is stored or the owner asks for its field. */
  const zernioKey = (all: CloudKeys) => {
    const { zernioLogin: login, keys: stored, canChange } = all;
    const { state } = stored.zernio;
    if (!login) return row('zernio', all, zernioText(all));
    if (state === 'none' && !(canChange && open === 'zernio' && login.state !== 'connected')) return null;
    if (state !== 'set') return row('zernio', all);
    if (!usesZernioKey(all)) return row('zernio', all, NOT_USED);
    return row('zernio', all, setup?.zernio === 'wrong_key' ? zernioText(all) : IN_USE);
  };
  const model = (all: CloudKeys) => (
    <>
      <CloudModelChoice
        keys={all}
        // Not over a field that is open: a key can be typed in it.
        onNeedsKey={(name) => setOpen((now) => (now && document.getElementById(`workspace-key-${now}`) ? now : name))}
        onChange={changed}
      />
      {(['anthropic', 'openai', 'gemini'] as const).map((name) => row(name, all, modelKeyText(all, name)))}
    </>
  );
  const loading = isPending ? (
    <div className="px-4 py-3">
      <Skeleton className="h-9 w-full" aria-label="Loading the keys" />
    </div>
  ) : (
    <div className="px-4 py-3">
      <Problem onRetry={() => void refetch()}>Madison couldn&apos;t read the keys.</Problem>
    </div>
  );
  const rows = 'divide-y divide-border @container';

  return (
    <div id="keys" className="scroll-mt-4 space-y-3">
      <SettingsPanel title="Zernio" description={ownerNote}>
        {keys ? (
          <div className={rows}>
            {keys.zernioLogin ? (
              <ZernioRow
                keys={keys}
                state={zernioText(keys)}
                login={keys.zernioLogin}
                onUseKey={
                  keys.zernioLogin.state === 'none' && keys.keys.zernio.state === 'none' && keys.canStore && open !== 'zernio'
                    ? () => setOpen('zernio')
                    : null
                }
                onChange={changed}
              />
            ) : null}
            {zernioKey(keys)}
          </div>
        ) : (
          loading
        )}
      </SettingsPanel>
      <SettingsPanel title="Model and API keys" description={ownerNote}>
        {keys ? (
          <div className={rows}>
            {keys.canChange && !keys.canStore ? (
              <div className="px-4 py-3">
                <Problem>Madison cannot save keys right now. Try again in a few minutes.</Problem>
              </div>
            ) : null}
            {model(keys)}
          </div>
        ) : (
          loading
        )}
      </SettingsPanel>
    </div>
  );
}
