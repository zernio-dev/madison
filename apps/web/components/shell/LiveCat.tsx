'use client';

import { useReducedMotion, useSpring, useTransform } from 'motion/react';
import { useEffect, useRef, useState } from 'react';

import { CatIcon, EYES_REACH } from './CatIcon';

/** How far the eyes go up and down and the head to each side, in the units of the drawing (611 wide), and how far it tilts, in degrees. */
const LOOK = { y: 22, head: 22, tilt: 5 };
/** From this many pixels away the eyes reach their edge. */
const FAR = 300;
const SHUT = 0.08;
const BLINK_MS = 130;
/** With no pointer that moved for so long, the cat looks around by itself. */
const ALONE_MS = 4000;
const SPRING = { stiffness: 220, damping: 24 };

/**
 * The cat of the tab icon, alive, as on Madison's site: it opens its eyes, looks to each side, then follows the pointer with its
 * eyes and head, and blinks, all inside the tile of the icon. With reduced motion it is simply there.
 */
export function LiveCat({ className }: { className?: string }) {
  const still = useReducedMotion();
  const ref = useRef<SVGSVGElement>(null);
  const [open, setOpen] = useState(false);
  const x = useSpring(0, SPRING);
  const y = useSpring(0, SPRING);
  const tilt = useSpring(0, SPRING);
  const headX = useTransform(tilt, (to) => (to / LOOK.tilt) * LOOK.head);
  const headY = useTransform(y, (to) => to / 2);

  useEffect(() => {
    if (still) return;
    const timers = new Set<number>();
    const after = (ms: number, run: () => void) => {
      const timer = window.setTimeout(() => {
        timers.delete(timer);
        run();
      }, ms);
      timers.add(timer);
    };
    let movedAt = Number.NEGATIVE_INFINITY;
    const look = (toX: number, toY: number) => {
      x.set(toX * (toX < 0 ? EYES_REACH.left : EYES_REACH.right));
      y.set(toY * LOOK.y);
      tilt.set(toX * LOOK.tilt);
    };
    const alone = () => performance.now() - movedAt > ALONE_MS;
    const glance = (toX: number) => {
      if (alone()) look(toX, 0);
    };
    const onMove = ({ clientX, clientY }: PointerEvent) => {
      const box = ref.current?.getBoundingClientRect();
      if (!box) return;
      movedAt = performance.now();
      const dx = clientX - (box.left + box.width / 2);
      const dy = clientY - (box.top + box.height / 2);
      const distance = Math.hypot(dx, dy) || 1;
      const reach = Math.min(distance / FAR, 1) / distance;
      look(dx * reach, dy * reach);
    };
    const lookAround = (from: number) => {
      after(from, () => glance(-1));
      after(from + 800, () => glance(1));
      after(from + 1600, () => glance(0));
    };
    const live = () => {
      after(2800 + Math.random() * 2500, () => {
        setOpen(false);
        after(BLINK_MS, () => setOpen(true));
        if (alone()) lookAround(500);
        live();
      });
    };
    after(250, () => setOpen(true));
    lookAround(900);
    live();
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, [still, x, y, tilt]);

  return (
    <CatIcon
      ref={ref}
      className={className}
      head={{ style: { x: headX, y: headY, rotate: tilt } }}
      eyes={{ style: { x, y } }}
      lids={{ initial: false, animate: { scaleY: open || still ? 1 : SHUT }, transition: { duration: 0.1 } }}
    />
  );
}
