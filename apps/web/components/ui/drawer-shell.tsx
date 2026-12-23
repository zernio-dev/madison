'use client';

import { useEffect, type ComponentProps, type ComponentType, type ReactNode, type Ref } from 'react';
import { closeSuccessNotices } from '@/components/ui/close-success-notices';
import { DrawerHeader, DrawerIconTile, type DrawerHeaderProps } from '@/components/ui/drawer-header';
import { Sheet, SheetContent } from '@/components/ui/sheet';
import { keepOpenForRowClicks, SwapIn, useShownWhileClosing } from '@/components/ui/drawer-swap';
import { DrawerStepPortal, StepTitle, useDrawerStepHostFor } from '@/components/ui/drawer-step';
import { cn } from '@/libs/design-system';

type SheetBehaviour = Pick<
  ComponentProps<typeof SheetContent>,
  'onKeyDown' | 'onFocusCapture' | 'onOpenAutoFocus' | 'onCloseAutoFocus' | 'onEscapeKeyDown' | 'onInteractOutside' | 'onPointerDownOutside' | 'onFocusOutside'
>;

/**
 * THE drawer a page builds by hand (a tool, a settings panel, a flow), when it is neither an item's detail (`DetailView`)
 * nor one form (`FormView`): the shared header on top, then `DrawerBody` and an optional `DrawerFooter`. Opened while another
 * drawer is open, it is a step of that drawer instead (its back arrow and Escape close it), never a second drawer over it;
 * except with a `swapKey`, a drawer beside the page opened from the page itself, which is always its own drawer.
 */
export function DrawerShell({ open, onOpenChange, confirmClose, icon: Icon, picture, title, status, description, shortScreenDescription, chips, actions, tools, tabs, size = 'md', swapKey, children, ...behaviour }: Omit<DrawerHeaderProps, 'picture'> & SheetBehaviour & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Opened as a step of another drawer: asked before that drawer's X closes it (Back and Escape go through `onOpenChange`).
   * False keeps it open. As its own drawer every close already goes through `onOpenChange`.
   */
  confirmClose?: () => boolean | Promise<boolean>;
  /** Framed above the title, as FormView does. `picture` replaces it with the item's own (a platform, a flag, an avatar). */
  icon?: ComponentType<{ className?: string }>;
  picture?: ReactNode;
  /** `xl` is for drawers people work in (an editor, a composer, a builder); a drawer that informs stays `md` or `lg`. */
  size?: ComponentProps<typeof SheetContent>['size'];
  /**
   * The identity of what the drawer shows, for one opened from a table row: the page stays live behind it, a click on another
   * row swaps the content with the detail's motion, and a click anywhere else closes it.
   */
  swapKey?: string;
  children: ReactNode;
}) {
  // Held through the exit: a caller's `swapKey={item?.id}` goes undefined as it closes, which would turn the closing drawer modal.
  const heldSwapKey = useShownWhileClosing({ open, item: swapKey });
  const beside = heldSwapKey !== undefined;
  const host = useDrawerStepHostFor(open && !beside);
  const { onInteractOutside } = behaviour;
  useEffect(() => { if (open) closeSuccessNotices(); }, [open]);
  const picked = picture ?? (Icon && <DrawerIconTile icon={Icon} />);
  if (open && !beside && host === undefined) return null;
  if (host) {
    const back = () => onOpenChange(false);
    return (
      <DrawerStepPortal host={host} onBack={back} confirmClose={confirmClose} onEscapeKeyDown={behaviour.onEscapeKeyDown} label={typeof title === 'string' ? title : undefined}>
        <DrawerHeader inStep picture={picked} title={<StepTitle onBack={back}>{title}</StepTitle>} {...{ status, description, shortScreenDescription, chips, actions, tools, tabs }} />
        {children}
      </DrawerStepPortal>
    );
  }
  const content = (
    <>
      <DrawerHeader picture={picked} {...{ title, status, description, shortScreenDescription, chips, actions, tools, tabs }} />
      {children}
    </>
  );
  return (
    <Sheet open={open} onOpenChange={onOpenChange} modal={!beside}>
      <SheetContent
        size={size}
        className="flex w-full flex-col gap-0 p-0"
        {...behaviour}
        onInteractOutside={beside ? (event) => { keepOpenForRowClicks(event); onInteractOutside?.(event); } : onInteractOutside}
      >
        {beside ? <SwapIn swapKey={heldSwapKey} className="flex min-h-0 min-w-0 flex-1 flex-col">{content}</SwapIn> : content}
      </SheetContent>
    </Sheet>
  );
}

const DRAWER_BODY_LAYOUT = {
  stack: 'space-y-(--sheet-gap) overflow-y-auto',
  flex: 'flex flex-col gap-(--sheet-gap) overflow-y-auto',
  fill: 'flex flex-col overflow-y-hidden',
} as const;

/**
 * THE shared scrollable body for every drawer (`DrawerShell`, `DetailView`, `FormView`, and custom sheets):
 * scrolls vertically only (`overflow-x-hidden`), constrains flex/grid children (`min-w-0`, `[&>*]:min-w-0`),
 * and wraps long unbroken tokens (`break-words`) so nothing pushes the drawer into horizontal scroll.
 */
export function DrawerBody({
  ref,
  layout = 'stack',
  className,
  children,
}: {
  ref?: Ref<HTMLDivElement>;
  layout?: keyof typeof DRAWER_BODY_LAYOUT;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      ref={ref}
      data-slot="drawer-body"
      className={cn(
        'scrollbar-subtle min-h-0 min-w-0 flex-1 overflow-x-hidden overscroll-contain px-(--sheet-gutter) py-(--sheet-padding) break-words [&>*]:min-w-0',
        DRAWER_BODY_LAYOUT[layout],
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * Actions right-aligned, the main one last; a destructive one may sit alone on the left with `ml-auto` on the rest. `wrap`: when they don't
 * fit on one line they wrap with the main one on top, and on a phone each takes the full width, so none runs out of a narrow drawer.
 */
export function DrawerFooter({ className, wrap = false, children }: { className?: string; wrap?: boolean; children: ReactNode }) {
  return <div className={cn('flex min-w-0 items-center justify-end gap-2 border-t border-border px-(--sheet-gutter) py-2', wrap && 'flex-wrap-reverse max-sm:[&>*]:grow', className)}>{children}</div>;
}
