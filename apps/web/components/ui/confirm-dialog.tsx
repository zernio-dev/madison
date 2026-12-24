"use client";

import React, { useState } from 'react';
import { ConfirmHost } from './confirm-context';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AlertTriangle } from '@/components/ui/icons';
import { StatusDot } from '@/components/ui/status-dot';

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: React.ReactNode;
  /** Bulleted "this will…" consequences shown above the actions. */
  consequences?: React.ReactNode[];
  confirmLabel?: string;
  cancelLabel?: string;
  /** For a question that deletes, ends or risks something: the warning mark in the title. Defaults to true. */
  destructive?: boolean;
  /** For what cannot be undone: confirm stays disabled until this exact text (e.g. the workspace's name) is typed. */
  typeToConfirm?: string;
  /** Extra content above the actions (e.g. an optional question). It never gates the confirm. */
  extra?: React.ReactNode;
  /** Keeps confirm off while what the dialog promises is not known yet (its consequences still loading, or failed to load). Cancel stays live, unlike `loading`. */
  confirmDisabled?: boolean;
  loading?: boolean;
  /** Keeps Cancel and the X live while `loading`, for work that finishes on its own once the dialog closes. */
  closableWhileLoading?: boolean;
  onConfirm: () => void | Promise<void>;
  /** A second, rarer way to confirm (e.g. "Disconnect and delete history now"), under the main actions. Off while `loading`. */
  secondaryAction?: { label: string; onClick: () => void | Promise<void> };
}

/** Controlled confirmation modal. For a one-off yes/no prefer `useConfirm()`. */
export default function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  consequences,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = true,
  typeToConfirm,
  extra,
  confirmDisabled = false,
  loading = false,
  closableWhileLoading = false,
  onConfirm,
  secondaryAction,
}: ConfirmDialogProps) {
  const locked = loading && !closableWhileLoading;
  const [typed, setTyped] = useState('');
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setTyped('');
  }
  const blocked = confirmDisabled || (!!typeToConfirm && typed !== typeToConfirm);
  const hasConsequences = !!consequences && consequences.length > 0;
  const consequenceList = hasConsequences && (
    <ul className="mt-1 space-y-1.5 rounded-lg border border-border bg-muted/40 p-3 text-sm text-foreground/80 look-v2:space-y-1 look-v2:p-2">
      {consequences.map((c, i) => (
        // oxlint-disable-next-line react/no-array-index-key -- items have no stable id to key on
        <li key={i} className="flex gap-2">
          <StatusDot tone={destructive ? 'danger' : 'neutral'} className="mt-1.5" />
          <span className="min-w-0 wrap-anywhere">{c}</span>
        </li>
      ))}
    </ul>
  );
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!locked) onOpenChange(o); }}>
      {/* A dialog with nothing to describe it says so, rather than pointing at a description that is not there. */}
      <DialogContent className="sm:max-w-md" {...(!description && !hasConsequences && { 'aria-describedby': undefined })}>
        <DialogHeader>
          {/* A long name or email in the title wraps before the close X instead of running under it. */}
          <DialogTitle className="flex items-center gap-2 pr-6">
            {destructive && <AlertTriangle className="w-5 h-5 shrink-0" />}
            <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
          </DialogTitle>
          {description && <DialogDescription className="pt-1">{description}</DialogDescription>}
        </DialogHeader>

        {hasConsequences && (description ? consequenceList : (
          // Without a description the consequences are what the dialog says, so they describe it to assistive tech.
          <DialogDescription asChild>
            <div>{consequenceList}</div>
          </DialogDescription>
        ))}

        {typeToConfirm && (
          <div className="space-y-1.5">
            <label htmlFor="confirm-dialog-typed" className="type-caption">
              Type <span className="font-mono text-foreground">{typeToConfirm}</span> to confirm
            </label>
            <Input id="confirm-dialog-typed" value={typed} autoComplete="off" onChange={(event) => setTyped(event.target.value)} />
          </div>
        )}

        {extra}

        <DialogFooter className="mt-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={locked}>
            {cancelLabel}
          </Button>
          <Button variant={destructive ? 'destructive' : 'default'} disabled={blocked} onClick={() => onConfirm()} loading={loading}>
            {confirmLabel}
          </Button>
        </DialogFooter>
        {secondaryAction && (
          <div className="flex sm:justify-end">
            <Button variant="ghost" size="sm" className="w-full sm:w-auto" disabled={blocked || loading} onClick={() => secondaryAction.onClick()}>
              {secondaryAction.label}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export { ConfirmDialog };

export type { ConfirmOptions } from "./confirm-context";
export { useConfirm } from "./confirm-context";

/** Renders the one dialog every `useConfirm()` below it opens. Mount once per app shell; a new `page` closes the open one as a cancel. */
export function ConfirmProvider({ children, page }: { children: React.ReactNode; page?: string | null }) {
  return <ConfirmHost Dialog={ConfirmDialog} page={page}>{children}</ConfirmHost>;
}
