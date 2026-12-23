"use client";

import { forwardRef, useId, useState, type ComponentProps, type ComponentType, type ReactNode } from "react";
import { motion } from "framer-motion";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Minus, RotateCcw } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Count } from "@/components/ui/count";
import {
  DRILL_SLIDE,
  DRILL_SLIDE_TRANSITION,
  SidebarGroupLabel,
  sidebarMenuButtonVariants,
} from "@/components/ui/sidebar";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/libs/design-system";

/**
 * Filters beside a list, or in a filter popover (pass `className="border-0"` there). A white block whose header and
 * rows are the sidebar's own section label and rows, so both read the same.
 */
export function FilterPanel({ title, onReset, dirty = false, children, className }: {
  title: ReactNode;
  /** A reset icon in the header, shown while `dirty`. */
  onReset?: () => void;
  dirty?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <PanelFrame className={className} header={<PanelTitle title={title} onReset={onReset} dirty={dirty} />}>
      <div className="space-y-px">{children}</div>
    </PanelFrame>
  );
}

export interface FilterPage {
  id: string;
  title: string;
  /** Values picked on the page, shown beside its row. */
  activeCount?: number;
  content: ReactNode;
}

/**
 * A `FilterPanel` for several groups of options: each group is a row that drills into its own page, like a sidebar
 * section's pages. The header stays put and names the open page; the way back is the page's first row. `children` sit
 * above the rows on the first page.
 */
export function FilterMenu({ title, onReset, dirty = false, pages, children, className }: {
  title: ReactNode;
  onReset?: () => void;
  dirty?: boolean;
  pages: FilterPage[];
  children?: ReactNode;
  className?: string;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const page = pages.find((candidate) => candidate.id === openId);
  const panelKey = page?.id ?? "root";
  const direction = page ? 1 : -1;
  const [seenPanelKey, setSeenPanelKey] = useState(panelKey);
  const [animateEnter, setAnimateEnter] = useState(false);
  if (seenPanelKey !== panelKey) {
    setSeenPanelKey(panelKey);
    setAnimateEnter(true);
  }
  return (
    <PanelFrame className={className} header={<PanelTitle title={page?.title ?? title} onReset={onReset} dirty={dirty} />}>
      {/* Enter-only motion (no AnimatePresence mode="wait"): mode="wait" can wedge if panelKey flips mid-exit. */}
      <motion.div
        key={panelKey}
        custom={direction}
        variants={DRILL_SLIDE}
        initial={animateEnter ? "enter" : false}
        animate="center"
        transition={DRILL_SLIDE_TRANSITION}
        className="space-y-px"
      >
        {page ? (
          <>
            <button type="button" onClick={() => setOpenId(null)} className={cn(sidebarMenuButtonVariants(), "text-muted-foreground")}>
              <ChevronLeft />
              All filters
            </button>
            {page.content}
          </>
        ) : (
          <>
            {children}
            {pages.map((candidate) => <PageRow key={candidate.id} page={candidate} onOpen={() => setOpenId(candidate.id)} />)}
          </>
        )}
      </motion.div>
    </PanelFrame>
  );
}

function PanelFrame({ header, children, className }: { header: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div data-slot="filter-panel" className={cn("flex min-h-0 flex-col border border-border bg-card", className)}>
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-1">{header}</div>
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-1">{children}</div>
    </div>
  );
}

function PanelTitle({ title, onReset, dirty }: { title: ReactNode; onReset?: () => void; dirty: boolean }) {
  return (
    <>
      <SidebarGroupLabel className="min-w-0 flex-1">{title}</SidebarGroupLabel>
      {onReset && dirty && (
        // Beside the icon: above it, the hint covers the "Filter" button that opened the panel and takes its presses.
        <Tooltip content="Reset filters" side="left">
          <Button type="button" variant="ghost" size="icon-xs" onClick={onReset} aria-label="Reset filters" className="shrink-0 text-muted-foreground hover:text-foreground">
            <RotateCcw />
          </Button>
        </Tooltip>
      )}
    </>
  );
}

function PageRow({ page, onOpen }: { page: FilterPage; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className={sidebarMenuButtonVariants()}>
      <span className="min-w-0 flex-1 truncate">{page.title}</span>
      {!!page.activeCount && <Count tone="outline" count={page.activeCount} />}
      <ChevronRight className="text-muted-foreground" />
    </button>
  );
}

export type FacetState = "off" | "include" | "exclude";

export interface FacetItem {
  value: string;
  label: ReactNode;
  /** Already formatted, so a list can compact large numbers ("1.2K"). */
  count?: ReactNode;
  icon?: ReactNode;
  /** Hover text, for a label that may be cut. */
  title?: string;
}

/**
 * A group's options, as sidebar rows. `indicator="checkbox"` marks each row with a box (a check to include, a minus
 * to exclude); `"row"` fills the picked row, for a single choice read like navigation (categories). The caller owns
 * the value: `stateOf` says how each row is marked and `onToggle` gets the row clicked.
 */
export function FacetList({ items, stateOf, onToggle, indicator = "checkbox", mono = false }: {
  items: FacetItem[];
  stateOf: (value: string) => FacetState;
  onToggle: (value: string) => void;
  indicator?: "checkbox" | "row";
  mono?: boolean;
}) {
  return (
    <ul className="space-y-px">
      {items.map((item) => {
        const state = stateOf(item.value);
        return (
          <li key={item.value}>
            <button
              type="button"
              onClick={() => onToggle(item.value)}
              title={item.title}
              aria-pressed={state !== "off"}
              data-active={indicator === "row" && state !== "off"}
              className={indicator === "checkbox" ? cn(sidebarMenuButtonVariants({ size: "sm" }), "gap-3") : sidebarMenuButtonVariants()}
            >
              {indicator === "checkbox" && <FacetBox state={state} />}
              {item.icon}
              <span className={cn("min-w-0 flex-1 truncate", mono && "font-mono", state === "exclude" && "line-through decoration-danger/60")}>{item.label}</span>
              {item.count !== undefined && <span className="shrink-0 type-caption tabular-nums">{item.count}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function FacetBox({ state }: { state: FacetState }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-3.5 shrink-0 items-center justify-center rounded-sm border border-input bg-card",
        state === "include" && "border-foreground bg-foreground text-background",
        state === "exclude" && "border-danger-solid bg-danger-solid text-white",
      )}
    >
      {state === "include" && <Check className="size-3" strokeWidth={3} />}
      {state === "exclude" && <Minus className="size-3" strokeWidth={3} />}
    </span>
  );
}

/** A row to pick, filled while `active`; its `actions` take the count's place while the row is hovered or focused, and are not in the DOM before the row's first hover or focus. */
export function FilterRow({ icon, label, count, active, onSelect, actions }: {
  icon?: ReactNode;
  label: ReactNode;
  count?: ReactNode;
  active: boolean;
  onSelect: () => void;
  actions?: ReactNode;
}) {
  // Actions mount on the row's first hover or focus: mounted for every row up front, a list of hundreds of profiles took
  // ~400ms to open its popover, long enough that people clicked again and closed it.
  const [actionsMounted, setActionsMounted] = useState(false);
  const mountActions = () => setActionsMounted(true);
  return (
    <div className="group/row relative" onPointerEnter={actions ? mountActions : undefined} onFocus={actions ? mountActions : undefined}>
      <button type="button" data-active={active} aria-pressed={active} onClick={onSelect} className={sidebarMenuButtonVariants()}>
        {icon}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {count !== undefined && <span className="shrink-0 type-caption tabular-nums group-focus-within/row:invisible group-hover/row:invisible">{count}</span>}
      </button>
      {actions && actionsMounted && <div className="absolute inset-y-0 right-1 hidden items-center group-focus-within/row:flex group-hover/row:flex">{actions}</div>}
    </div>
  );
}

export function FilterRowAction({ label, icon: Icon, onClick, danger = false }: { label: string; icon: ComponentType; onClick: () => void; danger?: boolean }) {
  return (
    <Tooltip content={label}>
      <Button type="button" variant="ghost" size="icon-xs" aria-label={label} onClick={onClick} className={cn("text-muted-foreground", danger ? "hover:text-danger" : "hover:text-foreground")}>
        <Icon />
      </Button>
    </Tooltip>
  );
}

/** A yes/no filter as a row: the label on the left, its checkbox on the right. */
export function FilterToggle({ label, checked, onCheckedChange }: { label: ReactNode; checked: boolean; onCheckedChange: (checked: boolean) => void }) {
  const id = useId();
  return (
    <label htmlFor={id} className={cn(sidebarMenuButtonVariants(), "cursor-pointer")}>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{label}</span>
      <Checkbox id={id} checked={checked} onCheckedChange={(next) => onCheckedChange(next === true)} />
    </label>
  );
}

/**
 * A row that opens a picker of its own (a date range): its name on the left, the current value on the right, like
 * `FilterDropdown variant="row"`. Forwards its ref and props, so it can be a `PopoverTrigger asChild`.
 */
export const FilterRowTrigger = forwardRef<HTMLButtonElement, Omit<ComponentProps<"button">, "value"> & { label: ReactNode; value: ReactNode; icon?: ReactNode }>(
  ({ label, value, icon, className, ...props }, ref) => (
    <button ref={ref} type="button" className={cn(sidebarMenuButtonVariants(), "data-[state=open]:bg-accent", className)} {...props}>
      <span className="mr-auto text-muted-foreground">{label}</span>
      {icon}
      <span className="truncate tabular-nums">{value}</span>
      <ChevronDown className="text-muted-foreground" />
    </button>
  ),
);
FilterRowTrigger.displayName = "FilterRowTrigger";
