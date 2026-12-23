'use client';

import { type RefObject, useEffect, useState } from 'react';

/** Where the eyes look from and how far they go, in the units of the drawing; how far the head turns, in degrees. */
export type CatLook = { eyesAt: { x: number; y: number }; viewBoxWidth: number; x: number; y: number; tilt: number };

export type CatPhase = 'waiting' | 'intro' | 'live';

/**
 * The life of a Madison cat: it waits until most of it is on screen, plays its intro (globals.css: it rises, opens its
 * eyes and looks to each side), then follows the pointer with its eyes and blinks every few seconds. With reduced motion
 * the cat is simply there. The svg gets --look-x, --look-y and --tilt; its intro ends with the animation cat-turn.
 */
export function useLiveCat(ref: RefObject<SVGSVGElement | null>, look: CatLook) {
  const [phase, setPhase] = useState<CatPhase>('waiting');
  const [blink, setBlink] = useState(false);
  const { eyesAt, viewBoxWidth, x: lookX, y: lookY, tilt } = look;

  useEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setPhase('live');
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setPhase('intro');
          observer.disconnect();
        }
      },
      { threshold: 0.6 },
    );
    observer.observe(svg);
    return () => observer.disconnect();
  }, [ref]);

  useEffect(() => {
    const svg = ref.current;
    if (!svg || phase !== 'live') return;
    let frame = 0;
    const onMove = (event: PointerEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const box = svg.getBoundingClientRect();
        const viewBox = svg.viewBox.baseVal;
        const scale = box.width / viewBoxWidth;
        const dx = event.clientX - (box.left + (eyesAt.x - viewBox.x) * scale);
        const dy = event.clientY - (box.top + (eyesAt.y - viewBox.y) * scale);
        const distance = Math.hypot(dx, dy) || 1;
        // Near the cat the eyes move a little; from 300 pixels away they reach their edge.
        const reach = Math.min(distance / 300, 1);
        const x = (dx / distance) * reach;
        const y = (dy / distance) * reach;
        svg.style.setProperty('--look-x', `${(x * lookX).toFixed(2)}px`);
        svg.style.setProperty('--look-y', `${(y * lookY).toFixed(2)}px`);
        svg.style.setProperty('--tilt', `${(x * tilt).toFixed(2)}deg`);
      });
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      cancelAnimationFrame(frame);
    };
  }, [ref, phase, eyesAt.x, eyesAt.y, viewBoxWidth, lookX, lookY, tilt]);

  useEffect(() => {
    if (phase !== 'live' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let timer = 0;
    const next = () => {
      timer = window.setTimeout(
        () => {
          setBlink(true);
          timer = window.setTimeout(() => {
            setBlink(false);
            next();
          }, 160);
        },
        3000 + Math.random() * 3000,
      );
    };
    next();
    return () => window.clearTimeout(timer);
  }, [phase]);

  return {
    'data-phase': phase,
    'data-blink': blink || undefined,
    onAnimationEnd: (event: { animationName: string }) => {
      if (event.animationName === 'cat-turn') setPhase('live');
    },
  };
}
