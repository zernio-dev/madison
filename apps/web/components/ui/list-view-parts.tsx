"use client";

import Link from "next/link";
import { cn } from "@/libs/design-system";
import { ChevronDown, MoreHorizontal } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Count } from "@/components/ui/count";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ResponsiveLabel } from "@/components/ui/responsive-label";
import type { ListViewAction, ListViewRowAction } from "@/components/ui/list-view-types";
import { runInsteadOfLink } from './run-instead-of-link';
import { Spinner } from "./spinner";
import { EARLY_CLICK_ATTR } from "./early-click-script";
import { settleEarlyClick, useEarlyClickPendingMark } from "./early-click";

function HeaderButton({ action, primary, phoneMenu = false, overflowed = false }: {
  action: ListViewAction;
  primary: boolean;
  phoneMenu?: boolean;
  overflowed?: boolean;
}) {
  const Icon = action.icon;
  const iconOnly = action.display === "icon";
  const content = (
    <>
      {/* A click before hydration marks the button `data-early-pending` (early-click-script): the spinner stands in for the icon. */}
      {action.earlyClick && <Spinner className="hidden group-data-[early-pending]/early:inline-flex" />}
      {Icon && !action.loading && <Icon className={cn(action.display === "text" && "look-v2:hidden", action.earlyClick && "group-data-[early-pending]/early:hidden")} />}
      <span className={cn(iconOnly && "look-v2:sr-only")}><ResponsiveLabel label={action.label} shortLabel={action.shortLabel} /></span>
      {action.count !== undefined && <Count count={action.count} />}
    </>
  );
  const variant = primary ? "default" : "outline";
  const className = cn(
    action.hideOnPhone || phoneMenu ? "hidden sm:inline-flex" : undefined,
    overflowed && "look-v2:sm:hidden",
    iconOnly && "look-v2:w-(--size-control-md) look-v2:px-0!",
    action.earlyClick && "group/early data-[early-pending]:cursor-progress",
  );
  const earlyClick = action.earlyClick;
  useEarlyClickPendingMark(earlyClick);
  const early = earlyClick ? { [EARLY_CLICK_ATTR]: earlyClick } : undefined;
  // A click once hydrated acts now: a click queued before it must not act again when the page gets ready.
  const onClick = earlyClick && action.onClick ? () => { settleEarlyClick(earlyClick); action.onClick?.(); } : action.onClick;
  const title = iconOnly ? action.label : undefined;
  if (action.href && !action.disabled) {
    return <Button asChild size="sm" variant={variant} className={className} title={title}><Link href={action.href} onClick={runInsteadOfLink(action.onClick)}>{content}</Link></Button>;
  }
  return <Button size="sm" variant={variant} className={className} title={title} onClick={onClick} disabled={action.disabled} loading={action.loading} {...early}>{content}</Button>;
}

function phoneMenuAction({ label, count, icon, onClick, href, disabled, loading }: ListViewAction): ListViewRowAction {
  return { label: count === undefined ? label : `${label} (${count})`, icon, onClick, href, disabled: disabled || loading };
}

const VISIBLE_SECONDARY_ACTIONS = 2;

export function HeaderActions({ primary, secondary = [], primaryInEmptyState = false }: {
  primary?: ListViewAction;
  secondary?: ListViewAction[];
  /** The empty state already offers the main action, so the top row does not repeat it. */
  primaryInEmptyState?: boolean;
}) {
  const phoneMenu = primary ? secondary.filter((action) => !action.hideOnPhone) : [];
  const overflow = secondary.slice(VISIBLE_SECONDARY_ACTIONS);
  return (
    <>
      {secondary.map((action, index) => (
        <HeaderButton key={action.label} action={action} primary={false} phoneMenu={!!primary} overflowed={index >= VISIBLE_SECONDARY_ACTIONS} />
      ))}
      {phoneMenu.length > 0 && (
        <div className="sm:hidden">
          <RowActionsMenu label="More actions" actions={phoneMenu.map(phoneMenuAction)} />
        </div>
      )}
      {/* Two looks: only the new look folds the secondary actions past the first two into a menu. */}
      {overflow.length > 0 && (
        <div className="hidden look-v2:sm:block">
          <RowActionsMenu label="More actions" triggerVariant="outline" actions={overflow.map(phoneMenuAction)} />
        </div>
      )}
      {/* Two looks: only the new look drops the main action while the empty state shows it. */}
      {primary && <div className={cn("contents", primaryInEmptyState && "look-v2:hidden")}><HeaderButton action={primary} primary /></div>}
    </>
  );
}

export function RowActionsMenu({ actions, label = "Row actions", triggerVariant = "ghost", size = "icon-sm", text }: {
  actions: ListViewRowAction[];
  label?: string;
  triggerVariant?: "ghost" | "outline";
  /** `icon` (medium) where the menu closes a page's top row beside medium buttons. */
  size?: "icon-sm" | "icon";
  /** A labelled outline trigger ("More" and a chevron) in place of the bare "···", where the actions must stay in plain sight. */
  text?: string;
}) {
  const confirm = useConfirm();
  const run = async (action: ListViewRowAction) => {
    if (action.confirm) {
      const confirmed = await confirm({ ...action.confirm, tone: action.destructive ? "danger" : "default" });
      if (!confirmed) return;
    }
    await action.onClick?.();
  };
  const safe = actions.filter((action) => !action.destructive);
  const destructive = actions.filter((action) => action.destructive);
  const item = (action: ListViewRowAction) => {
    const label = action.hint
      ? <span className="flex flex-col"><span>{action.label}</span><span className="type-caption">{action.hint}</span></span>
      : action.label;
    const content = <>{action.icon && <action.icon />}{label}</>;
    const variant = action.destructive ? "destructive" : "default";
    if (action.href && !action.disabled) {
      return <DropdownMenuItem key={action.label} variant={variant} asChild><Link href={action.href}>{content}</Link></DropdownMenuItem>;
    }
    return (
      <DropdownMenuItem key={action.label} variant={variant} disabled={action.disabled} onSelect={() => void run(action)}>
        {content}
      </DropdownMenuItem>
    );
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {text ? (
          <Button variant="outline" size="sm" aria-label={label}>{text}<ChevronDown /></Button>
        ) : (
          <Button variant={triggerVariant} size={size} aria-label={label} className={cn(triggerVariant === "ghost" && "text-muted-foreground hover:text-foreground")}>
            <MoreHorizontal />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max min-w-44">
        {safe.map(item)}
        {safe.length > 0 && destructive.length > 0 && <DropdownMenuSeparator />}
        {destructive.map(item)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

