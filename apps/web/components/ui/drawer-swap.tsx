"use client";

import { useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { scaleTokens } from "@/libs/design-system";

const seconds = (token: string) => parseFloat(token) / 1000;
const bezier = (token: string) => token.slice(token.indexOf("(") + 1, -1).split(",").map(Number) as [number, number, number, number];
const SWAP_OUT = { duration: seconds(scaleTokens["motion-exit-duration"]) / 2, ease: bezier(scaleTokens["motion-exit-ease"]) };
const SWAP_IN = { duration: seconds(scaleTokens["motion-enter-duration"]), ease: bezier(scaleTokens["motion-enter-ease"]) };

/** When the drawer moves to another item, the old one fades out and the new one rises in; the first item rides the sheet's slide. */
export function SwapIn({ swapKey, className, children }: { swapKey: string | undefined; className?: string; children: ReactNode }) {
  const reduceMotion = useReducedMotion();
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={swapKey}
        className={className}
        initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0, transition: SWAP_IN }}
        exit={{ opacity: 0, transition: SWAP_OUT }}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}

/** The last item a drawer showed, held while it slides out so its content (and whether it sits beside the page) survives the exit. */
export function useShownWhileClosing<Item>({ open, item }: { open: boolean; item: Item | null | undefined }): Item | undefined {
  const [shown, setShown] = useState(item ?? undefined);
  const [wasOpen, setWasOpen] = useState(open);
  if (item && item !== shown) setShown(item);
  if (open !== wasOpen) {
    setWasOpen(open);
    // Opened with no item (a create drawer reusing the same shell): an item from an earlier opening is not what it closes on.
    if (open && !item) setShown(undefined);
  }
  return item ?? (open ? undefined : shown);
}

/**
 * A click on a row that opens a drawer swaps what this one shows, instead of closing it and sliding the next one in. On a
 * card ("card") its own buttons and links do their own thing. Focus moving onto the row counts too: a click focuses it,
 * so Radix reports that focus as a second outside interaction after the pointerdown.
 */
export const keepOpenForRowClicks = (event: Event) => {
  if (!(event.target instanceof Element)) return;
  const opener = event.target.closest<HTMLElement>("[data-opens-detail]");
  if (!opener) return;
  const control = event.target.closest("button, a, input, [role=menuitem]");
  if (opener.dataset.opensDetail === "card" && control && opener.contains(control)) return;
  event.preventDefault();
};
