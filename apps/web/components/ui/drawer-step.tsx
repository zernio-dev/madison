'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { DrawerCoveredContext, topOpenDrawerHost, useNearestDrawerHost, type DrawerStepHost } from '@/components/ui/drawer-step-host';
import { SheetBackButton } from '@/components/ui/sheet-back-button';
import { DismissLockProvider, useDismissLockRegistry } from '@/components/ui/dismiss-lock';
import { cn } from '@/libs/design-system';

/**
 * The drawer a step lands in is fixed when it opens: the one it is rendered in, else the one open on the page, else none
 * (`null`). Read after the commit, so a drawer that closes in the same update (it hides while its step shows) is not taken.
 */
export function useDrawerStepHostFor(open: boolean): DrawerStepHost | null | undefined {
  const nearest = useNearestDrawerHost();
  const [resolved, setResolved] = useState<{ host: DrawerStepHost | null } | null>(null);
  useLayoutEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- follow-up: derive during render, key or move to the handler
    if (!open) setResolved(null);
    else setResolved((current) => current ?? { host: nearest?.isOpen() ? nearest : topOpenDrawerHost() });
  }, [open, nearest]);
  return open && resolved ? resolved.host : undefined;
}

function useBridgedDismissLock(host: DrawerStepHost) {
  const lock = useDismissLockRegistry();
  useEffect(() => (lock.locked ? host.lockDismiss() : undefined), [lock.locked, host]);
  return lock;
}

/**
 * The bare step: covers the host drawer's view with `children` (which draw their own header, with a `SheetBackButton`),
 * registers Back and Escape, moves focus in and gives it back. `DrawerShell` (and so `FormView`) opens through it on its own
 * when a drawer is already open, so a drawer never opens over another one.
 */
export function DrawerStepPortal({ host, onBack, onClose, confirmClose, onEscapeKeyDown, label, className, children }: {
  host: DrawerStepHost;
  onBack: () => void;
  /** Asked before the host drawer's X closes it while this step is open; false keeps the drawer, and the step, open. */
  confirmClose?: () => boolean | Promise<boolean>;
  /** Called when the drawer holding the step closes. Defaults to `onBack`. */
  onClose?: () => void;
  /** Escape goes back unless this prevents it (a step busy with work it would lose). */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const latest = useRef({ onBack, onClose, confirmClose, onEscapeKeyDown });
  const lock = useBridgedDismissLock(host);
  useEffect(() => {
    latest.current = { onBack, onClose, confirmClose, onEscapeKeyDown };
  });
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const unregister = host.push({
      back: (event) => {
        if (event) latest.current.onEscapeKeyDown?.(event);
        if (!event?.defaultPrevented) latest.current.onBack();
      },
      dismiss: () => (latest.current.onClose ?? latest.current.onBack)(),
      confirmClose: () => latest.current.confirmClose?.() ?? true,
    });
    panel.current?.querySelector<HTMLElement>('button[aria-label="Back"]')?.focus();
    return () => {
      unregister();
      if (opener?.isConnected) opener.focus();
    };
  }, [host]);
  const layer = host.layer();
  if (!layer) return null;
  return createPortal(
    <div ref={panel} role="region" aria-label={label} className={cn('absolute inset-0 flex min-w-0 flex-col overflow-x-hidden bg-background look-v2:bg-popover animate-in fade-in-0 duration-enter ease-enter', className)}>
      <DrawerCoveredContext.Provider value={false}><DismissLockProvider lock={lock}>{children}</DismissLockProvider></DrawerCoveredContext.Provider>
    </div>,
    layer,
  );
}

/** A step header's title: the back arrow, then the step's name. */
export function StepTitle({ onBack, children }: { onBack: () => void; children: ReactNode }) {
  return <span className="flex items-center gap-2"><SheetBackButton onClick={onBack} />{children}</span>;
}
