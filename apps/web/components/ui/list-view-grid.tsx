"use client";

import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { EmptyState, ErrorState, type ListEmptyState } from "@/components/ui/empty-state";
import { LayoutGrid, List } from "@/components/ui/icons";
import { Skeleton } from "@/components/ui/skeleton";
import { SubNav } from "@/components/ui/sub-nav";

export type ListViewMode = "table" | "grid";

/** Two cards to a row on a phone, then at most five, each at least 11rem wide; the calc takes off the four gutters between five columns. */
export const CARD_GRID = "grid grid-cols-2 gap-(--size-page-gutter) sm:grid-cols-[repeat(auto-fill,minmax(max(11rem,calc((100%_-_4*var(--size-page-gutter))/5)),1fr))]";

/** The list/grid switch: an icon-only pill at the end of the top row. */
export function ViewSwitch({ view, onChange }: { view: ListViewMode; onChange: (view: ListViewMode) => void }) {
  return (
    <SubNav
      variant="pill"
      aria-label="View"
      items={[
        { value: "table", label: "List view", icon: List, iconOnly: true },
        { value: "grid", label: "Grid view", icon: LayoutGrid, iconOnly: true },
      ]}
      value={view}
      onChange={onChange}
    />
  );
}

// A card holds its own controls (connect, copy, the menu); a click on one of them is theirs, not the card's.
const isOwnControl = (target: EventTarget) => target instanceof Element && !!target.closest("button, a, input, [role=menuitem]");

/** A card that opens its record on click or Enter, while the controls inside it keep their own clicks. */
export function OpenableCard({ onOpen, onHover, opensDetail = false, children }: { onOpen?: () => void; onHover?: () => void; opensDetail?: boolean; children: ReactNode }) {
  if (!onOpen) return <>{children}</>;
  const open = (event: MouseEvent) => {
    if (!isOwnControl(event.target)) onOpen();
  };
  const openWithKey = (event: KeyboardEvent) => {
    if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      onOpen();
    }
  };
  return (
    // "card": only a click on the card itself swaps the drawer (`keepOpenForRowClicks`); its own buttons do their own thing.
    <div role="button" tabIndex={0} data-opens-detail={opensDetail ? "card" : undefined} onClick={open} onKeyDown={openWithKey} onMouseEnter={onHover} className="cursor-pointer focus-visible:outline-hidden [&>*]:h-full focus-visible:[&>*]:border-ring">
      {children}
    </div>
  );
}

/** A ListView's rows as cards, with the same loading, empty and error states as its table. */
export function CardGrid<Row>({ rows, rowKey, card, opensDetail, onOpen, loading, error, onRetry, retryLabel, empty, footer }: {
  rows: Row[];
  rowKey: (row: Row) => string;
  card: (row: Row) => ReactNode;
  opensDetail?: boolean;
  onOpen?: (row: Row) => void;
  loading: boolean;
  error?: ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
  empty: ListEmptyState;
  footer?: ReactNode;
}) {
  if (error) {
    return <div className="border border-border bg-card"><ErrorState message={error} onRetry={onRetry} retryLabel={retryLabel} /></div>;
  }
  if (loading) {
    return (
      <div className={CARD_GRID} aria-busy>
        {Array.from({ length: 8 }, (_, index) => <Skeleton key={index} className="h-20" />)}
      </div>
    );
  }
  if (rows.length === 0) {
    return <EmptyState size="section" {...empty} />;
  }
  return (
    <div className="flex flex-col gap-(--size-page-gutter)">
      <div className={CARD_GRID}>
        {rows.map((row) => <OpenableCard key={rowKey(row)} opensDetail={opensDetail} onOpen={onOpen && (() => onOpen(row))}>{card(row)}</OpenableCard>)}
      </div>
      {footer}
    </div>
  );
}
