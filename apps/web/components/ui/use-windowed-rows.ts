"use client";

import { useLayoutEffect, useState, type RefObject } from "react";
import { measureElement as measureRow, observeElementRect, useVirtualizer } from "@tanstack/react-virtual";

/** A viewport that reads 0px tall (not laid out yet, hidden, or jsdom) still mounts a first window of this height. */
const UNMEASURED_VIEWPORT_PX = 600;
const DEFAULT_OVERSCAN = 10;

function scrollingAncestor(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}

/**
 * Windowing for rows that live inside markup VirtualList cannot own (a `<table>`'s `<tbody>`): the rows in view plus
 * `overscan` on each side are mounted, every loaded row stays reachable by scrolling, and `padTop` / `padBottom` keep
 * the scroll height of the whole list (draw them as spacer rows). Rows may differ in height: pass `measure` as each
 * mounted row's `ref`, with `data-index` set to its index.
 *
 * `frame` is the element the rows scroll inside, and `framed` says whether it scrolls them itself. When it does not (it
 * grows with its rows and the page scrolls), the nearest scrolling ancestor is used, offset by where the frame starts in
 * it; that offset is measured again whenever the frame or the ancestor resizes.
 */
export function useWindowedRows({ count, frame, framed, getKey, estimateSize, enabled, overscan = DEFAULT_OVERSCAN }: {
  count: number;
  frame: RefObject<HTMLElement | null>;
  framed: boolean;
  /** Row heights are remembered per key, so rows added at the top keep their own. */
  getKey: (index: number) => string | number;
  estimateSize: number;
  enabled: boolean;
  overscan?: number;
}) {
  const [scroller, setScroller] = useState<{ element: HTMLElement; margin: number } | null>(null);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!enabled || !element) return;
    const page = framed ? null : scrollingAncestor(element);
    const target = page ?? element;
    const measure = () => {
      const margin = page ? element.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop : 0;
      setScroller((current) => (current?.element === target && current.margin === margin ? current : { element: target, margin }));
    };
    measure();
    if (!page || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(page);
    if (page.firstElementChild instanceof HTMLElement) observer.observe(page.firstElementChild);
    return () => observer.disconnect();
  }, [enabled, frame, framed]);

  // oxlint-disable-next-line react/incompatible-library -- TanStack Virtual returns functions the compiler cannot memoize, so it skips this hook
  const virtualizer = useVirtualizer({
    count: enabled ? count : 0,
    getScrollElement: () => scroller?.element ?? frame.current,
    getItemKey: getKey,
    estimateSize: () => estimateSize,
    overscan,
    scrollMargin: scroller?.margin ?? 0,
    observeElementRect: (instance, onRect) => observeElementRect(instance, (rect) => onRect(rect.height > 0 ? rect : { ...rect, height: UNMEASURED_VIEWPORT_PX })),
    // A row measured at 0 (hidden, or jsdom) keeps its estimate, so the window never swells to every row.
    measureElement: (element, entry, instance) => {
      const size = measureRow(element, entry, instance);
      return size > 0 ? size : estimateSize;
    },
  });

  if (!enabled) return { indexes: null, padTop: 0, padBottom: 0, measure: undefined };
  const items = virtualizer.getVirtualItems();
  const margin = virtualizer.options.scrollMargin;
  const padTop = items.length > 0 ? items[0].start - margin : 0;
  const padBottom = items.length > 0 ? virtualizer.getTotalSize() - (items[items.length - 1].end - margin) : 0;
  return { indexes: items.map((item) => item.index), padTop, padBottom, measure: virtualizer.measureElement };
}
