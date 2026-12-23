'use client';

import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Download, Trash2 } from '@/components/ui/icons';
import { WaitStatus } from '@/components/ui/wait-status';
import { downloadFile } from '@/libs/download';
import type { WorkspaceExit } from '@/libs/workspace-exit';

import { DeleteWorkspaceDialog } from './DeleteWorkspaceDialog';
import { SettingsPanel } from './SettingsPanel';

const messageOf = (error: unknown) => (error instanceof Error ? error.message : 'The export failed. Try again.');

/** The export of the whole workspace as one zip. One for the panel and the dialog, so that its wait shows in both. */
const useWorkspaceExport = () => useMutation({ mutationFn: () => downloadFile('/api/workspace/export', 'workspace-export.zip') });
export type WorkspaceExport = ReturnType<typeof useWorkspaceExport>;

/** Under the button that starts it: the wait, what went wrong, or that the file is there. */
export function ExportState({ zip }: { zip: WorkspaceExport }) {
  if (zip.isPending) return <WaitStatus text="Madison makes the zip. Keep this page open." />;
  if (zip.isError) return <Callout tone="danger">{messageOf(zip.error)}</Callout>;
  if (zip.isSuccess)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        The zip is in your downloads.
      </p>
    );
  return null;
}

/** For an owner, at the end of Settings of a hosted workspace: take the data out, and delete the workspace. */
export function WorkspaceExitPanel({ exit }: { exit: WorkspaceExit }) {
  const zip = useWorkspaceExport();
  const [open, setOpen] = useState(false);
  return (
    <SettingsPanel title="Your data">
      <div className="divide-y divide-border">
        <div className="space-y-2 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="min-w-0 flex-1 basis-64 text-sm text-foreground">
              Chats, reports, checks, rule data, settings, members and the brain in one zip, without your keys and the images in chats
            </h3>
            <Button type="button" size="sm" variant="outline" loading={zip.isPending} onClick={() => zip.mutate()}>
              {zip.isPending ? null : <Download />}
              Export
            </Button>
          </div>
          <ExportState zip={zip} />
        </div>
        {exit.canDelete ? (
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <h3 className="min-w-0 flex-1 basis-64 text-sm text-foreground">This workspace and all its data</h3>
            <Button type="button" size="sm" variant="ghost-danger" onClick={() => setOpen(true)}>
              <Trash2 />
              Delete workspace
            </Button>
          </div>
        ) : null}
      </div>
      {exit.canDelete ? <DeleteWorkspaceDialog exit={exit} zip={zip} open={open} onOpenChange={setOpen} /> : null}
    </SettingsPanel>
  );
}
