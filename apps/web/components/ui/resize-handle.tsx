"use client";

import { useEffect, useState, type KeyboardEvent, type PointerEvent } from "react";
import { cn } from "@/libs/design-system";

/** What `useResizableWidth` hands a panel and its `ResizeHandle`. `maxWidth` is the widest the panel can get right now. */
export interface ResizableWidth {
  width: number;
  minWidth: number;
  maxWidth: number;
  resize: (width: number) => void;
  reset: () => void;
}

const KEYBOARD_STEP = 16;

type WidthLimit = number | (() => number);

const resolveLimit = (limit: WidthLimit) => (typeof limit === "number" ? limit : limit());

function readStoredWidth(storageKey: string): number | null {
  try {
    const stored = Number(window.localStorage.getItem(storageKey));
    return Number.isFinite(stored) && stored > 0 ? stored : null;
  } catch {
    return null;
  }
}

function storeWidth({ storageKey, width }: { storageKey: string; width: number | null }) {
  try {
    if (width === null) window.localStorage.removeItem(storageKey);
    else window.localStorage.setItem(storageKey, String(width));
  } catch {
    return;
  }
}

/**
 * A panel's width in px, remembered in this browser under `storageKey`. `width` is what the person picked, held between
 * `minWidth` and `maxWidth`, so a window that got narrower takes room from the panel and gives it back when it widens again.
 * A `maxWidth` function is called in the browser only: after each render (it may read the layout that render produced), when
 * the window is resized and on every `resize`. Until its first call the panel is at most `defaultWidth` wide, and a limit
 * under `minWidth` counts as `minWidth`.
 */
export function useResizableWidth({ storageKey, defaultWidth, minWidth, maxWidth }: {
  storageKey: string;
  defaultWidth: number;
  minWidth: number;
  maxWidth: WidthLimit;
}): ResizableWidth {
  const [picked, setPicked] = useState(defaultWidth);
  const [measuredLimit, setMeasuredLimit] = useState(defaultWidth);

  useEffect(() => {
    const stored = readStoredWidth(storageKey);
    // oxlint-disable-next-line react/set-state-in-effect -- reads browser state after hydration
    if (stored !== null) setPicked(stored);
  }, [storageKey]);

  // A limit function is usually written inline, so it is new on every render and this runs after each one:
  // that is what lets a limit that reads another panel's width settle once that panel has been laid out.
  useEffect(() => {
    if (typeof maxWidth === "number") return;
    const measure = () => setMeasuredLimit(maxWidth());
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [maxWidth]);

  const atLeastMin = (limit: number) => Math.max(minWidth, Math.round(limit));
  const within = ({ width, limit }: { width: number; limit: number }) => Math.min(Math.max(Math.round(width), minWidth), atLeastMin(limit));
  const limitNow = typeof maxWidth === "number" ? maxWidth : measuredLimit;

  return {
    width: within({ width: picked, limit: limitNow }),
    minWidth,
    maxWidth: atLeastMin(limitNow),
    resize: (next: number) => {
      const width = within({ width: next, limit: resolveLimit(maxWidth) });
      setPicked(width);
      storeWidth({ storageKey, width });
    },
    reset: () => {
      setPicked(defaultWidth);
      storeWidth({ storageKey, width: null });
    },
  };
}

const EDGE = {
  left: { place: "-left-1.25 after:left-1", grows: "ArrowLeft", shrinks: "ArrowRight" },
  right: { place: "-right-1.25 after:right-1", grows: "ArrowRight", shrinks: "ArrowLeft" },
} as const;

/**
 * The drag handle on one edge of a panel: drag it, use the arrow keys while it has focus, or double-click it to go back to the
 * default. It goes directly inside the panel, which must be positioned and draw its own 1px border on that edge: the handle adds
 * no line, it recolours that one on hover and on keyboard focus.
 */
export function ResizeHandle({ edge, label, panel }: { edge: keyof typeof EDGE; label: string; panel: ResizableWidth }) {
  const side = EDGE[edge];
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!box || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    panel.resize(edge === "left" ? box.right - event.clientX : event.clientX - box.left);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== side.grows && event.key !== side.shrinks) return;
    event.preventDefault();
    panel.resize(panel.width + (event.key === side.grows ? KEYBOARD_STEP : -KEYBOARD_STEP));
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={panel.width}
      aria-valuemin={panel.minWidth}
      aria-valuemax={panel.maxWidth}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onKeyDown={onKeyDown}
      onDoubleClick={panel.reset}
      className={cn(
        "absolute inset-y-0 z-10 w-2 cursor-col-resize touch-none after:absolute after:inset-y-0 after:w-px after:bg-transparent hover:after:bg-ring focus-visible:outline-hidden focus-visible:after:bg-ring",
        side.place,
      )}
    />
  );
}
