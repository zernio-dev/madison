'use client';

import { type FormEvent, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { APP_KEY_NAME_MAX } from '@madison/core/madison/app-keys/contract';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { DrawerBody, DrawerFooter, DrawerShell } from '@/components/ui/drawer-shell';
import { Copy, Plug, SquareCheck } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useWait } from '@/hooks/use-wait';

import { createAppKey, readAppKeysAgain } from './app-keys-api';

/** The command that connects Claude Code. A name in it that a shell can misread is not there: it is the same for each key. */
const commandOf = (address: string, key: string) =>
  `claude mcp add --transport http madison ${address} --header "Authorization: Bearer ${key}"`;

function CopyRow({ title, text }: { title: string; text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2_000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  return (
    <section aria-label={title} className="space-y-1.5">
      <div className="flex min-h-8 items-center justify-between gap-4">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        <Button type="button" size="sm" variant="outline" aria-label={`Copy: ${title}`} onClick={() => void copy()}>
          {copied ? <SquareCheck aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <code className="block rounded-sm bg-muted px-2 py-1.5 font-mono text-xs text-foreground [overflow-wrap:anywhere]">{text}</code>
    </section>
  );
}

function NewKey({ onDone }: { onDone: () => void }) {
  const queryClient = useQueryClient();
  const { waiting, problem, run } = useWait();
  // Only here, and gone with the drawer: Madison itself keeps no copy that it could show again.
  const [key, setKey] = useState<string | null>(null);
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name') ?? '');
    await run(async () => setKey((await createAppKey(name)).key), 'The key is not made. Try again.');
    void readAppKeysAgain(queryClient);
  };
  if (key !== null) {
    const address = `${window.location.origin}/mcp`;
    return (
      <>
        <DrawerBody>
          <Callout>Copy the key now. Madison does not show it again.</Callout>
          <CopyRow title="Command for Claude Code" text={commandOf(address, key)} />
          <CopyRow title="Key" text={key} />
          <CopyRow title="Address" text={address} />
        </DrawerBody>
        <DrawerFooter>
          <Button type="button" onClick={onDone}>
            Done
          </Button>
        </DrawerFooter>
      </>
    );
  }
  return (
    <>
      <DrawerBody>
        {problem ? <Callout tone="danger">{problem}</Callout> : null}
        <form id="app-key-form" onSubmit={(event) => void onSubmit(event)} className="space-y-1.5">
          <Label htmlFor="app-key-name">Name</Label>
          <Input
            id="app-key-name"
            name="name"
            required
            maxLength={APP_KEY_NAME_MAX}
            placeholder="Laptop"
            autoComplete="off"
            disabled={waiting}
          />
        </form>
      </DrawerBody>
      <DrawerFooter>
        <Button type="submit" form="app-key-form" loading={waiting}>
          {waiting ? 'Creating…' : 'Create key'}
        </Button>
      </DrawerFooter>
    </>
  );
}

/** The side panel that makes a key for an app, and shows it one time. */
export function AppKeyDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <DrawerShell
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      icon={Plug}
      title="Connect an app"
    >
      {open ? <NewKey onDone={onClose} /> : null}
    </DrawerShell>
  );
}
