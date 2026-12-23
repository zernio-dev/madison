"use client";

import { useLayoutEffect, type RefObject } from "react";

const ROWS = '[data-sidebar="menu-item"], [data-sidebar="group-label"], [data-sidebar="group-back"], [data-slot="notice-deck"]';
// A row is at most this tall (a folded notice, a two-line label): a bigger cut means something else crosses the edge.
const MAX_TRIM_PX = 56;

/**
 * Bottom space for a scroll box of rows (the sidebar nav) so that, scrolled to the top, its edge falls between two rows,
 * never through one: a row cut in half above the footer reads as hidden under it (a row under the footer). Sets the
 * box's bottom margin to the pixels to take off its height: none when everything fits, or the row on the edge is taller
 * than a row. It writes the style itself, with no React state, so it can never feed a render loop (React #185);
 * anything that throws while measuring drops the trim and stops it.
 */
export function useWholeRowsAtRest(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    // The trim on screen (kept here, not read back from the style, which a caller may set too): the box's height
    // without it is clientHeight + applied().
    let trim = 0;
    const applied = () => trim;
    const apply = (px: number) => {
      if (px === trim) return;
      trim = px;
      box.style.marginBottom = px ? `${px}px` : "";
    };
    const measure = (): number => {
      const height = box.clientHeight + applied();
      if (box.scrollHeight <= height + 1) return 0;
      const top = box.getBoundingClientRect().top - box.scrollTop;
      let label: number | null = null; // the top of a group label right above, so it never sits last with its rows cut off
      for (const row of box.querySelectorAll<HTMLElement>(ROWS)) {
        const rect = row.getBoundingClientRect();
        if (!rect.height) continue;
        const rowTop = rect.top - top;
        if (rowTop + rect.height <= height + 0.5) {
          label = row.dataset.sidebar === "group-label" ? rowTop : null;
          continue;
        }
        const cut = Math.max(0, Math.floor(height - rowTop));
        if (cut > MAX_TRIM_PX) return 0;
        const orphan = label === null ? cut : Math.floor(height - label);
        return orphan <= 2 * MAX_TRIM_PX ? orphan : cut;
      }
      return 0;
    };
    const resizes = typeof ResizeObserver === "function" ? new ResizeObserver(() => update()) : null;
    // Rows come and go (a section's pages, Settings, a notice folding).
    const mutations = new MutationObserver(() => {
      observe();
      update();
    });
    const stop = () => {
      resizes?.disconnect();
      mutations.disconnect();
    };
    // Guard: the trim cannot change its own input (the height without it), but a layout this hook did not foresee must
    // still never make it flicker without end: past 30 changes within a second, further ones are dropped.
    let changes: number[] = [];
    const update = () => {
      try {
        const next = measure();
        if (next === applied()) return;
        const now = performance.now();
        changes = changes.filter((at) => now - at < 1000);
        if (changes.length >= 30) return;
        changes.push(now);
        apply(next);
      } catch (error) {
        stop();
        apply(0);
        console.error("[sidebar-trim] stopped after an error", error);
      }
    };
    const observe = () => {
      if (!resizes) return;
      resizes.disconnect();
      resizes.observe(box);
      for (const child of box.children) resizes.observe(child);
    };
    observe();
    mutations.observe(box, { childList: true, subtree: true });
    update();
    return () => {
      stop();
      apply(0);
    };
  }, [ref]);
}

/** useWholeRowsAtRest as a component that renders nothing, so it can sit inside the box under its own error boundary. */
export function WholeRowsAtRest({ boxRef }: { boxRef: RefObject<HTMLElement | null> }): null {
  useWholeRowsAtRest(boxRef);
  return null;
}
