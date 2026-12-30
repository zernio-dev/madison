'use client';

import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { AlertTriangle, Download } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { WaitStatus } from '@/components/ui/wait-status';
import { deleteWorkspaceHere } from '@/libs/delete-workspace';
import { plainName } from '@/libs/plain-name';
import type { WorkspaceExit } from '@/libs/workspace-exit';

import { ExportState, type WorkspaceExport } from './WorkspaceExitPanel';

/** What goes, as delete.ts removes it (packages/core/madison/workspace-exit): its tables, its files and its stored state. */
const GOES = [
  'Chats, reports and scheduled chats',
  'Checks, what they found, and Madison’s suggestions',
  'The rule data in Madison',
  'The brain and its history',
  'The keys that Madison stores, and its connection to Zernio',
  'Settings, members and invites',
];

const STAYS = [
  'Everything in Zernio and in your ad accounts',
  'Rules in Zernio, also those made with Madison. They keep running',
  'A record of who deleted it and when, our staff’s records about the workspace, and the use of each day in numbers',
  'Copies of the last jobs of Madison’s checks, for a few days',
  'Copies in our database backups. They go when those backups end',
  'Each person’s login: name, email and picture, and when they got their free workspace',
];

function Part({ title, items }: { title: string; items: readonly string[] }) {
  return (
    <div className="space-y-1">
      <h3 className="text-sm font-medium text-foreground">{title}</h3>
      <ul className="list-disc space-y-0.5 pl-5 text-sm text-muted-foreground">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

/** The delete of a hosted workspace, for its owner: what goes, what stays, the export, and the name typed to confirm. */
export function DeleteWorkspaceDialog({
  exit,
  zip,
  open,
  onOpenChange,
}: {
  exit: WorkspaceExit;
  zip: WorkspaceExport;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [typed, setTyped] = useState('');
  const remove = useMutation({ mutationFn: () => deleteWorkspaceHere(exit.workspaceId) });
  // Also after it ended: the page is on its way to another one.
  const busy = remove.isPending || remove.isSuccess;
  const matches = plainName(typed) === exit.name;
  const change = (next: boolean) => {
    if (busy) return;
    setTyped('');
    remove.reset();
    onOpenChange(next);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (matches && !busy && !zip.isPending) remove.mutate();
  };
  let state: ReactNode = null;
  if (busy) state = <WaitStatus text="Madison stops what runs and deletes the data. Keep this page open." />;
  else if (remove.isError) state = <Callout tone="danger">{remove.error.message}</Callout>;
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 pr-6">
              <AlertTriangle className="size-5 shrink-0" />
              <span className="min-w-0 [overflow-wrap:anywhere]">Delete {exit.name}?</span>
            </DialogTitle>
            <DialogDescription>There is no undo. What runs now stops. You and every member are logged out.</DialogDescription>
          </DialogHeader>
          <Part title="What goes for good" items={GOES} />
          <Part title="What stays" items={STAYS} />
          {exit.suspended ? (
            <p className="text-sm text-foreground">This workspace is suspended. After the delete, its owner gets no new free workspace.</p>
          ) : null}
          <div className="space-y-2">
            <Button type="button" size="sm" variant="outline" loading={zip.isPending} disabled={busy} onClick={() => zip.mutate()}>
              {zip.isPending ? null : <Download />}
              Export first
            </Button>
            <ExportState zip={zip} />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="delete-workspace-name" className="block text-sm text-muted-foreground">
              Type <span className="font-medium text-foreground [overflow-wrap:anywhere]">{exit.name}</span> to confirm
            </label>
            <Input
              id="delete-workspace-name"
              value={typed}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              disabled={busy}
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
          {state}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => change(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={!matches || zip.isPending} loading={busy}>
              Delete workspace
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
