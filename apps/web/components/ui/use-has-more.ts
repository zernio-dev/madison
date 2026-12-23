"use client";

import { useEffect, useState, type RefObject } from "react";

type Edge = "above" | "below" | "right" | "left";

const PAST: Record<Edge, (el: HTMLElement) => boolean> = {
  above: (el) => el.scrollTop > 1,
  below: (el) => el.scrollTop + el.clientHeight < el.scrollHeight - 1,
  right: (el) => el.scrollLeft + el.clientWidth < el.scrollWidth - 1,
  left: (el) => el.scrollLeft > 1,
};

/**
 * Whether a scroll box has more content past each of `edges`: once scrolled, its top (`above`), its end (`below`), its right edge (`right`) or, once
 * scrolled, its left edge (`left`), kept current as it scrolls, resizes or gains children, for the fade that says a
 * list goes on. Pass `edges` as a constant: a new array each render re-subscribes.
 */
export function useHasMore<E extends Edge>({ ref, edges }: { ref: RefObject<HTMLElement | null>; edges: readonly E[] }): Record<E, boolean> {
  const [hasMore, setHasMore] = useState(() => Object.fromEntries(edges.map((edge) => [edge, false])) as Record<E, boolean>);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setHasMore((prev) => {
      const next = Object.fromEntries(edges.map((edge) => [edge, PAST[edge](el)])) as Record<E, boolean>;
      return edges.every((edge) => prev[edge] === next[edge]) ? prev : next;
    });
    const resizes = typeof ResizeObserver === "function" ? new ResizeObserver(update) : null;
    const observeChildren = () => {
      if (!resizes) return;
      resizes.disconnect();
      resizes.observe(el);
      for (const child of el.children) resizes.observe(child);
    };
    const mutations = new MutationObserver(() => {
      observeChildren();
      update();
    });
    observeChildren();
    update();
    mutations.observe(el, { childList: true });
    el.addEventListener("scroll", update, { passive: true });
    return () => {
      resizes?.disconnect();
      mutations.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, [ref, edges]);
  return hasMore;
}
