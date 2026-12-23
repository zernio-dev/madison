"use client";

import { createContext, Fragment, useCallback, useContext, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";

// The confirm context without the dialog it opens. components/ui/confirm-dialog.tsx re-exports these and passes the dialog
// (`ConfirmProvider`), which the app shell mounts once (components/shell/AppProviders.tsx).
export interface ConfirmOptions {
  title: string;
  description?: ReactNode;
  consequences?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
  /** Defaults to 'danger', like `ConfirmDialog`'s `destructive`. */
  tone?: 'danger' | 'default';
  typeToConfirm?: string;
  /** Extra content above the actions (e.g. an optional question). It never gates the confirm. */
  extra?: ReactNode;
}

export type Confirm = (options: ConfirmOptions) => Promise<boolean>;

export const ConfirmContext = createContext<Confirm | null>(null);

/** The props `ConfirmHost` hands its dialog: a subset of `ConfirmDialog`'s. */
export interface ConfirmHostDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  consequences?: ReactNode[];
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  typeToConfirm?: string;
  extra?: ReactNode;
  onConfirm: () => void | Promise<void>;
}

/**
 * Provides `useConfirm()` below it and renders `Dialog` for the pending confirm. `ConfirmProvider` passes the dialog itself. A new
 * `page` (the app shell passes the path) answers the open confirm with false: its question belongs to the page that asked it.
 */
export function ConfirmHost({ children, Dialog, page }: { children: ReactNode; Dialog: ComponentType<ConfirmHostDialogProps>; page?: string | null }) {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const [open, setOpen] = useState(false);
  const [confirmKey, setConfirmKey] = useState(0);
  const resolveRef = useRef<((confirmed: boolean) => void) | null>(null);

  const settle = useCallback((confirmed: boolean) => {
    resolveRef.current?.(confirmed);
    resolveRef.current = null;
    setOpen(false);
  }, []);

  useEffect(() => {
    if (resolveRef.current) settle(false);
  }, [page, settle]);

  const confirm = useCallback<Confirm>((next) => {
    resolveRef.current?.(false);
    setConfirmKey((key) => key + 1);
    setOptions(next);
    setOpen(true);
    return new Promise<boolean>((resolve) => { resolveRef.current = resolve; });
  }, []);

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {options && (
        <Dialog
          open={open}
          onOpenChange={(next) => { if (!next) settle(false); }}
          title={options.title}
          description={options.description}
          consequences={options.consequences}
          confirmLabel={options.confirmLabel}
          cancelLabel={options.cancelLabel}
          destructive={options.tone !== 'default'}
          typeToConfirm={options.typeToConfirm}
          extra={options.extra ? <Fragment key={confirmKey}>{options.extra}</Fragment> : undefined}
          onConfirm={() => settle(true)}
        />
      )}
    </ConfirmContext.Provider>
  );
}

// Renders outside the app shell (tests, the sign-in pages) have no ConfirmProvider; the native dialog keeps them working.
async function confirmNatively({ title, description }: ConfirmOptions): Promise<boolean> {
  const detail = typeof description === 'string' ? `\n\n${description}` : '';
  return window.confirm(`${title}${detail}`);
}

/** `if (!(await confirm({ title }))) return;` resolves false on cancel, Escape or a newer confirm. */
export function useConfirm(): Confirm {
  return useContext(ConfirmContext) ?? confirmNatively;
}
