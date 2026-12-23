'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

/** The width of the dark box in the design (the Figma frames). The screens are drawn 760px wide. */
const BOX_WIDTH = 622;
const SCREEN_LEFT = 40;

/**
 * As in the design: the screen starts `left` in (40px unless given) and `top` down, and bleeds out on the right and at
 * the bottom. A negative `left` hides the screen's left part, and the screen bleeds out on the left instead.
 */
type Framing = { top: number; left?: number };

/**
 * The dark box that holds one screen of Madison. A narrower box scales the whole picture down, so the framing stays
 * the same on every width.
 */
export function ProductShot({ framing, children }: { framing: Framing; children: ReactNode }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number; scale: number } | null>(null);
  const { top, left = SCREEN_LEFT } = framing;

  useEffect(() => {
    const box = boxRef.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const ratio = box.clientWidth / BOX_WIDTH;
      setPlace({ left: left * ratio, top: top * ratio, scale: ratio });
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [top, left]);

  return (
    <div ref={boxRef} className="shot" aria-hidden="true">
      <div
        className="shot__screen"
        style={place === null ? { visibility: 'hidden' } : { left: place.left, top: place.top, transform: `scale(${place.scale})` }}
      >
        {children}
      </div>
    </div>
  );
}
