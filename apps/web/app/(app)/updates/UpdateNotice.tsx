'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';

import { releasePage, UPDATE_GUIDE } from '@madison/core/madison/updates/release';

import { Button } from '@/components/ui/button';
import { DrawerBody, DrawerShell } from '@/components/ui/drawer-shell';
import { CloudDownload, Copy, ExternalLink, SquareCheck } from '@/components/ui/icons';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/components/ui/sidebar';

import { useUpdates } from './use-updates';

const OpenPanel = createContext<{ version: string; open: () => void } | null>(null);

const linkTo = (href: string, words: string) => (
  <Button asChild variant="outline" size="sm">
    <a href={href} target="_blank" rel="noreferrer">
      {words}
      <ExternalLink aria-hidden />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  </Button>
);

/** The command of the update, whole, with a button that copies it. Madison never runs it. */
function Command({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(command).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  return (
    <div className="space-y-2">
      {/* It wraps inside its box: a clone has a command longer than the panel. */}
      <code className="block rounded-md border border-border bg-muted px-3 py-2.5 font-mono text-xs leading-5 text-foreground select-all [overflow-wrap:anywhere]">
        {command}
      </code>
      <Button type="button" size="sm" onClick={() => void copy()}>
        {copied ? <SquareCheck aria-hidden /> : <Copy aria-hidden />}
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

/**
 * The newer release of a self-hosted Madison, for its owner: the button in the sidebar (UpdateButton) and the side panel with the
 * command. The panel is here and not in the sidebar, whose sheet closes on a phone. `enabled` is false for every other Madison, and
 * until the set-up is finished: then nothing is asked.
 */
export function UpdateNotice({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const { data } = useUpdates({ enabled });
  const [opened, setOpened] = useState(false);
  const update = enabled ? data?.update : null;
  return (
    <OpenPanel.Provider value={update ? { version: update.version, open: () => setOpened(true) } : null}>
      {children}
      {update ? (
        <DrawerShell open={opened} onOpenChange={setOpened} title={`Update to ${update.version}`}>
          <DrawerBody>
            {update.command ? <Command command={update.command} /> : null}
            <div className="flex flex-wrap gap-2">
              {update.command ? null : linkTo(UPDATE_GUIDE, 'How to update')}
              {linkTo(releasePage(update.version), 'What is new')}
            </div>
          </DrawerBody>
        </DrawerShell>
      ) : null}
    </OpenPanel.Provider>
  );
}

/** "Update to 0.1.4" at the foot of the sidebar, over the person. Folded to icons, only the icon with its hint. */
export function UpdateButton() {
  const panel = useContext(OpenPanel);
  const { setOpenMobile } = useSidebar();
  if (!panel) return null;
  const words = `Update to ${panel.version}`;
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          tooltip={words}
          aria-label={words}
          className="border border-border bg-background hover:bg-accent"
          onClick={() => {
            setOpenMobile(false);
            panel.open();
          }}
        >
          <CloudDownload aria-hidden className="size-4 shrink-0" />
          <span>{words}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
