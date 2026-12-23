"use client";

/**
 * VirtualList: THE windowed list for long or endless lists (pickers with thousands of options, inbox threads, logs).
 *
 * It owns the scroll container and mounts only the rows in view plus `overscan` on each side, so a list of 30,000 keeps
 * a few dozen rows in the DOM while every loaded item stays reachable by scrolling. Rows may differ in height: each
 * mounted row is measured (`estimateSize` is only the first guess).
 *
 * - `reverse`: chat mode. The list opens at the bottom, stays pinned there while new items arrive (if the reader was at
 *   the bottom), and keeps the reader's place when older items are prepended (`onReachStart` loads them).
 * - `onReachEnd` / `onReachStart`: fire once per list length when the rendered window comes within `reachThreshold`
 *   items of an end, for infinite loading.
 * - `keyboardNavigation`: ArrowUp/ArrowDown/Home/End move focus between rows, to each row's first focusable child (a row without
 *   one is focused itself: rows get `tabIndex={-1}`, so they never add a tab stop of their own). Leave it off inside
 *   a component that already handles arrows (a Radix menu).
 * - `handle`: imperative `scrollToIndex` / `focusIndex`, e.g. for a search box that hands focus to the list.
 *
 * Never put one list in the DOM twice (desktop and phone): render one and style it per breakpoint.
 */

import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { measureElement as measureRow, observeElementRect, useVirtualizer } from "@tanstack/react-virtual";
import { cn } from "@/libs/utils/cn";

export interface VirtualListHandle {
  scrollToIndex: (index: number, align?: "start" | "center" | "end" | "auto") => void;
  /** Scrolls the row into the window, then focuses it (or its first focusable descendant). */
  focusIndex: (index: number) => void;
  /** The scroll container. */
  element: () => HTMLDivElement | null;
}

export interface VirtualListProps<T> {
  items: readonly T[];
  getKey: (item: T, index: number) => string | number;
  renderItem: (item: T, index: number) => ReactNode;
  /** First guess at a row's height in px, before it is measured. */
  estimateSize: number | ((index: number) => number);
  /** Rows mounted beyond each edge of the window. */
  overscan?: number;
  /** Chat mode: anchored to the bottom; prepending older items keeps the reader's place. */
  reverse?: boolean;
  onReachEnd?: () => void;
  onReachStart?: () => void;
  /** How many items from an end counts as reaching it. */
  reachThreshold?: number;
  keyboardNavigation?: boolean;
  handle?: Ref<VirtualListHandle>;
  /** The scroll container's classes; give it a height cap (`max-h-72`) or a height from its parent. */
  className?: string;
  style?: CSSProperties;
  itemClassName?: string;
  role?: string;
  itemRole?: string;
  "aria-label"?: string;
  /** Under the last row, inside the scroll area (a "Loading more" line). */
  footer?: ReactNode;
  /** Above the first row, inside the scroll area (a "Loading older" line). */
  header?: ReactNode;
}

const DEFAULT_OVERSCAN = 8;
const PINNED_SLACK_PX = 32;
/** A viewport that reads 0px tall (not laid out yet, hidden, or jsdom) still mounts a first window of this height. */
const UNMEASURED_VIEWPORT_PX = 600;

function firstFocusable(row: HTMLElement): HTMLElement {
  return row.querySelector<HTMLElement>('[role="menuitem"], [role="option"], button, a[href], [tabindex]:not([tabindex="-1"])') ?? row;
}

export function VirtualList<T>({
  items,
  getKey,
  renderItem,
  estimateSize,
  overscan = DEFAULT_OVERSCAN,
  reverse = false,
  onReachEnd,
  onReachStart,
  reachThreshold = 5,
  keyboardNavigation = false,
  handle,
  className,
  style,
  itemClassName,
  role,
  itemRole,
  footer,
  header,
  "aria-label": ariaLabel,
}: VirtualListProps<T>) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const estimate = useCallback((index: number) => (typeof estimateSize === "number" ? estimateSize : estimateSize(index)), [estimateSize]);
  // oxlint-disable-next-line react/incompatible-library -- TanStack Virtual returns functions the compiler cannot memoize, so it skips this component
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: estimate,
    overscan,
    getItemKey: (index) => getKey(items[index], index),
    observeElementRect: (instance, onRect) => observeElementRect(instance, (rect) => onRect(rect.height > 0 ? rect : { ...rect, height: UNMEASURED_VIEWPORT_PX })),
    // A row measured at 0 (hidden, or jsdom) keeps its estimate, so the window never swells to every row.
    measureElement: (element, entry, instance) => {
      const size = measureRow(element, entry, instance);
      return size > 0 ? size : estimate(Number(element.getAttribute("data-index")));
    },
  });
  const rows = virtualizer.getVirtualItems();

  const focusIndex = useCallback((index: number) => {
    if (index < 0 || index >= items.length) return;
    virtualizer.scrollToIndex(index, { align: "auto" });
    const focus = (attempt: number) => {
      const row = scrollRef.current?.querySelector<HTMLElement>(`[data-index="${index}"]`);
      if (row) firstFocusable(row).focus({ preventScroll: false });
      else if (attempt < 3) requestAnimationFrame(() => focus(attempt + 1));
    };
    focus(0);
  }, [items.length, virtualizer]);

  useImperativeHandle(handle, () => ({
    scrollToIndex: (index, align = "auto") => virtualizer.scrollToIndex(index, { align }),
    focusIndex,
    element: () => scrollRef.current,
  }), [virtualizer, focusIndex]);

  // Chat mode: open at the bottom, follow new items while pinned there, keep the place when older items are prepended.
  const pinned = useRef(true);
  // Chat mode asks for older items only once it has opened at the bottom.
  const [anchored, setAnchored] = useState(!reverse);
  const firstKey = items.length > 0 ? getKey(items[0], 0) : null;
  const lastKey = items.length > 0 ? getKey(items[items.length - 1], items.length - 1) : null;
  const previous = useRef<{ firstKey: typeof firstKey; lastKey: typeof lastKey; offset: number; size: number } | null>(null);
  useLayoutEffect(() => {
    if (!reverse) return;
    const before = previous.current;
    const element = scrollRef.current;
    previous.current = { firstKey, lastKey, offset: element?.scrollTop ?? 0, size: virtualizer.getTotalSize() };
    if (items.length === 0) return;
    if (!before || before.lastKey === null) {
      virtualizer.scrollToIndex(items.length - 1, { align: "end" });
      requestAnimationFrame(() => setAnchored(true));
      return;
    }
    if (before.firstKey !== firstKey && before.firstKey !== null) {
      const shifted = items.findIndex((item, index) => getKey(item, index) === before.firstKey);
      if (shifted > 0) {
        const offset = before.offset + (virtualizer.getOffsetForIndex(shifted, "start")?.[0] ?? 0);
        virtualizer.scrollToOffset(offset);
        if (element) element.scrollTop = offset;
        previous.current.offset = offset;
        return;
      }
    }
    if (before.lastKey !== lastKey && pinned.current) virtualizer.scrollToIndex(items.length - 1, { align: "end" });
  }, [reverse, firstKey, lastKey, items, getKey, virtualizer]);

  // Infinite loading: once per list length at each end.
  const firedEnd = useRef(-1);
  const firedStart = useRef(-1);
  const firstShown = rows[0]?.index;
  const lastShown = rows[rows.length - 1]?.index;
  useEffect(() => {
    if (lastShown === undefined || firstShown === undefined) return;
    if (onReachEnd && lastShown >= items.length - 1 - reachThreshold && firedEnd.current !== items.length) {
      firedEnd.current = items.length;
      onReachEnd();
    }
    if (onReachStart && anchored && firstShown <= reachThreshold && firedStart.current !== items.length) {
      firedStart.current = items.length;
      onReachStart();
    }
  }, [firstShown, lastShown, items.length, onReachEnd, onReachStart, reachThreshold, anchored]);

  const onScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight <= PINNED_SLACK_PX;
    if (previous.current) previous.current.offset = element.scrollTop;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!keyboardNavigation || event.nativeEvent.isComposing) return;
    const row = (event.target as HTMLElement).closest<HTMLElement>("[data-index]");
    if (!row || !scrollRef.current?.contains(row)) return;
    const index = Number(row.getAttribute("data-index"));
    const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    focusIndex(Math.max(0, Math.min(items.length - 1, next)));
  };

  return (
    <div
      ref={scrollRef}
      data-slot="virtual-list"
      onScroll={onScroll}
      onKeyDown={keyboardNavigation ? onKeyDown : undefined}
      className={cn("overflow-y-auto overscroll-contain", className)}
      style={style}
    >
      {header}
      {/* The list role sits on the rows' own container: a header or footer (Load more) inside a list breaks it for screen readers. */}
      <div role={role} aria-label={ariaLabel} style={{ height: virtualizer.getTotalSize(), position: "relative", width: "100%" }}>
        {rows.map((row) => (
          <div
            key={row.key}
            data-index={row.index}
            ref={virtualizer.measureElement}
            role={itemRole}
            aria-setsize={itemRole ? items.length : undefined}
            aria-posinset={itemRole ? row.index + 1 : undefined}
            tabIndex={keyboardNavigation ? -1 : undefined}
            className={itemClassName}
            style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${row.start}px)` }}
          >
            {renderItem(items[row.index], row.index)}
          </div>
        ))}
      </div>
      {footer}
    </div>
  );
}
