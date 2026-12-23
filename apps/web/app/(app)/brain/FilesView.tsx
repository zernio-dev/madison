'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ChevronRight, Copy, FileTextIcon, Folder, FolderOpen } from '@/components/ui/icons';
import { toast } from '@/components/ui/sonner';
import { cn } from '@/libs/design-system';
import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { timedFetch } from '@/libs/timed-fetch';
import type { CompanyTree, TreeNode } from '@madison/core/madison/brain/company-files-types';
import { MAX_TREE_ENTRIES } from '@madison/core/madison/brain/company-files-types';
import { BrainFile } from './BrainFile';

/** The tree of the company folder. A 404 means this install has no such folder: the Files tab is left out then, with no message. */
export class NoCompanyFolderError extends Error {}

export async function fetchCompanyTree(): Promise<CompanyTree> {
  const response = await timedFetch('/api/brain/files', { cache: 'no-store' });
  leaveWhenSignedOut(response);
  if (response.status === 404) throw new NoCompanyFolderError();
  if (!response.ok) throw new Error(`Files answered ${response.status}`);
  return response.json() as Promise<CompanyTree>;
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('Copied');
  } catch {
    toast.error("Couldn't copy");
  }
}

/** A browser cannot open Finder: the folder's path on the computer that runs Madison, to copy. */
function FolderPath({ tree }: { tree: CompanyTree }) {
  return (
    <div className="flex items-center gap-2 border-b border-border p-2 text-xs">
      <code className="min-w-0 flex-1 truncate rounded-sm bg-muted px-2 py-1 font-mono" title={tree.hostPath}>
        {tree.hostPathRelative ? `${tree.hostPath}${tree.hostPath.startsWith('./') ? ' in' : ', from'} your Madison folder` : tree.hostPath}
      </code>
      <Button
        variant="outline"
        size="sm"
        className="h-7 shrink-0 text-xs"
        onClick={() => void copyText(tree.hostPath)}
        aria-label="Copy the folder path"
      >
        <Copy aria-hidden /> Copy
      </Button>
    </div>
  );
}

const ROW =
  'flex w-full min-w-0 items-center gap-1.5 rounded-sm px-1.5 py-1 text-left text-sm hover:bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring';

function Branch({
  nodes,
  depth,
  opened,
  onToggle,
  selected,
  onSelect,
  cut,
}: {
  nodes: TreeNode[];
  /** The tree was cut: a folder with nothing under it may not have been read. */
  cut: boolean;
  depth: number;
  opened: ReadonlySet<string>;
  onToggle: (path: string) => void;
  selected: string | null;
  onSelect: (path: string) => void;
}) {
  return (
    <ul className="space-y-0.5">
      {nodes.map((node) => {
        const indent = { paddingLeft: `${depth * 0.875 + 0.375}rem` };
        if (node.type === 'file') {
          return (
            <li key={node.path}>
              <button
                type="button"
                title={node.path}
                aria-current={node.path === selected ? 'true' : undefined}
                className={cn(ROW, node.path === selected && 'bg-muted font-medium')}
                style={indent}
                onClick={() => onSelect(node.path)}
              >
                <FileTextIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate">{node.name}</span>
              </button>
            </li>
          );
        }
        const isOpen = opened.has(node.path);
        const Icon = isOpen ? FolderOpen : Folder;
        return (
          <li key={node.path}>
            <button
              type="button"
              title={node.path}
              aria-expanded={isOpen}
              className={ROW}
              style={indent}
              onClick={() => onToggle(node.path)}
            >
              <ChevronRight
                className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', isOpen && 'rotate-90')}
                aria-hidden
              />
              <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="truncate">{node.name}</span>
            </button>
            {isOpen ? (
              node.children.length > 0 ? (
                <Branch
                  nodes={node.children}
                  depth={depth + 1}
                  opened={opened}
                  onToggle={onToggle}
                  selected={selected}
                  onSelect={onSelect}
                  cut={cut}
                />
              ) : (
                <p className="py-1 text-xs text-muted-foreground" style={{ paddingLeft: `${(depth + 1) * 0.875 + 1.5}rem` }}>
                  {cut ? 'Not listed' : 'Empty'}
                </p>
              )
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** The company folder as a tree, and the chosen file beside it. Read-only. */
export function FilesView({ tree }: { tree: CompanyTree }) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const toggle = (path: string) =>
    setOpened((now) => {
      const next = new Set(now);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  return (
    <div className="flex h-[calc(100dvh-9.5rem)] min-h-96 flex-col overflow-hidden rounded-lg border border-border bg-card">
      {/* The cloud has no folder on a computer: no path to copy. */}
      {tree.hostPath ? <FolderPath tree={tree} /> : null}
      {tree.children.length === 0 ? (
        <div className="p-4">
          <EmptyState icon={Folder} title="The company folder is empty" message="Files you add to it show here." />
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(8rem,2fr)_3fr] md:grid-cols-[18rem_1fr] md:grid-rows-1">
          <nav aria-label="Company folder" className="min-h-0 overflow-auto border-b border-border p-2 md:border-b-0 md:border-r">
            <Branch
              nodes={tree.children}
              depth={0}
              opened={opened}
              onToggle={toggle}
              selected={selected}
              onSelect={setSelected}
              cut={tree.truncated}
            />
            {tree.truncated ? (
              <p className="p-2 text-xs text-muted-foreground">
                This folder is big: not every file is listed (at most {MAX_TREE_ENTRIES} entries, the top levels first).
              </p>
            ) : null}
          </nav>
          <div className="min-h-0 overflow-auto p-4">
            {selected ? (
              <BrainFile key={selected} path={selected} from="file" heading />
            ) : (
              <p className="text-sm text-muted-foreground">Choose a file to read it.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
