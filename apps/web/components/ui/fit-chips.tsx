"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/libs/design-system";
import { Badge } from "./badge";
import { Tooltip } from "./tooltip";

export interface FitChip {
  key: string;
  /** Read in the "+N" tooltip when the chip does not fit. */
  label: string;
  node: ReactNode;
}

/** How many chips fit in `available` px, leaving room for `more` (the "+N") whenever some are left out. Never fewer than one. */
export function countChipsThatFit({ available, widths, more, gap }: { available: number; widths: number[]; more: number; gap: number }): number {
  const total = widths.reduce((sum, width, index) => sum + width + (index > 0 ? gap : 0), 0);
  if (total <= available) return widths.length;
  let used = 0;
  for (let index = 0; index < widths.length; index++) {
    const next = used + (index > 0 ? gap : 0) + widths[index];
    if (next + gap + more > available) return Math.max(1, index);
    used = next;
  }
  return widths.length;
}

// A flex slot, not an inline one: inline, a chip with an icon sits on the icon's baseline and the "+N" beside it drops.
const CHIP_SLOT = "flex shrink-0";
// The one chip left shown when even it does not fit: it shrinks and ends in an ellipsis instead of being cut.
const LONE_CHIP_SLOT = "flex min-w-0 [&>*]:min-w-0 [&>*]:truncate";

/** The default "+N", for outline chips. Two looks: today's look keeps the bare grey text. */
function OutlineMore(label: string) {
  return (
    <>
      <span className="text-xs text-muted-foreground look-v2:hidden">{label}</span>
      <Badge variant="outline" className="hidden tabular-nums look-v2:inline-flex">{label}</Badge>
    </>
  );
}

/**
 * A row of chips on one line: the ones that fit whole, then a "+N" whose tooltip names the rest. It takes
 * its parent's width, so in a cell that also holds text give it a `min-w-0 flex-1` slot. `wrap` shows every chip over
 * several lines instead, for a detail drawer where height is free. The "+N" is an outline chip unless `more` draws it in
 * the chips' own style (a filled chip, a `StatusPill`), so it always reads as one more of them.
 */
export function FitChips({ chips, wrap = false, more = OutlineMore, className }: {
  chips: FitChip[];
  wrap?: boolean;
  more?: (label: string) => ReactNode;
  className?: string;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const moreRuler = useRef<HTMLSpanElement>(null);
  const widths = useRef<number[]>([]);
  const signature = chips.map((chip) => chip.key).join("\n");
  // Bumped when a font finishes loading (the new look's load on first use), since it changes every chip's width.
  const [fontEpoch, setFontEpoch] = useState(0);
  const [fit, setFit] = useState({ signature, fontEpoch, shown: chips.length });
  // A new set of chips renders whole once, so each chip is measured where it is drawn and never twice in the DOM.
  const measured = fit.signature === signature && fit.fontEpoch === fontEpoch;
  const shown = measured ? fit.shown : chips.length;

  useLayoutEffect(() => {
    const remeasure = () => setFontEpoch((epoch) => epoch + 1);
    const fonts = document.fonts;
    fonts?.addEventListener("loadingdone", remeasure);
    return () => fonts?.removeEventListener("loadingdone", remeasure);
  }, []);

  useLayoutEffect(() => {
    const container = box.current;
    const more = moreRuler.current;
    if (wrap || !container || !more) return;
    widths.current = Array.from(container.querySelectorAll(":scope > [data-chip]"), (chip) => chip.getBoundingClientRect().width);
    const refit = () => setFit({
      signature,
      fontEpoch,
      shown: countChipsThatFit({
        // Rounded up: `clientWidth` rounds a content-sized row down, so its own chips would no longer fit by a fraction of a pixel.
        available: Math.ceil(container.getBoundingClientRect().width),
        widths: widths.current,
        more: more.getBoundingClientRect().width,
        gap: parseFloat(getComputedStyle(container).columnGap) || 0,
      }),
    });
    refit();
    const observer = new ResizeObserver(refit);
    observer.observe(container);
    return () => observer.disconnect();
  }, [signature, fontEpoch, wrap]);

  if (wrap) return <span className={cn("flex flex-wrap items-center gap-1", className)}>{chips.map((chip) => <span key={chip.key} className={CHIP_SLOT}>{chip.node}</span>)}</span>;
  const hidden = chips.slice(shown);
  return (
    <span ref={box} className={cn("relative flex min-w-0 max-w-full items-center gap-1 overflow-hidden", className)}>
      {chips.slice(0, shown).map((chip) => <span key={chip.key} data-chip className={measured && shown === 1 ? LONE_CHIP_SLOT : CHIP_SLOT}>{chip.node}</span>)}
      {hidden.length > 0 && (
        <Tooltip content={hidden.map((chip) => chip.label).join(", ")}>
          <span className={CHIP_SLOT}>{more(`+${hidden.length}`)}</span>
        </Tooltip>
      )}
      <span ref={moreRuler} aria-hidden className="pointer-events-none invisible absolute left-0 top-0 flex whitespace-nowrap">
        {more(`+${chips.length}`)}
      </span>
    </span>
  );
}
