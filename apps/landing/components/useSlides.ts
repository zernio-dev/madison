'use client';

import { useEffect, useRef, useState, type PointerEvent } from 'react';

/**
 * The clock of a set of slides that play one after the other: What it does, Built on Zernio. The open slide plays for its
 * `seconds`, then the next one opens; a click (`open`) plays a slide from the start. The clock waits while the section is
 * off screen and while the browser tab is hidden. While the mouse is over the section, a slide that ended stays. With
 * reduced motion, `time` gives each slide its end at once, and the slides still move on.
 */
export function useSlides<T extends HTMLElement>(durations: readonly number[]) {
  const [active, setActive] = useState(0);
  const [hovered, setHovered] = useState(false);
  // The first slide plays when the section comes into view, not before.
  const [visible, setVisible] = useState(false);
  const [reduced, setReduced] = useState(false);
  // Seconds since the open slide opened.
  const [clock, setClock] = useState(0);
  const ref = useRef<T>(null);

  useEffect(() => {
    const section = ref.current;
    if (!section) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting ?? true), { threshold: 0.2 });
    observer.observe(section);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  // A frame loop while the section is on screen; the browser stops it while its tab is hidden.
  useEffect(() => {
    if (!visible) return;
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      // A long gap (the tab was hidden) counts as one frame, so the slide goes on where it was.
      // Read the step now: React may run the updater later, after `last` has moved on.
      const step = Math.min(now - last, 100) / 1000;
      last = now;
      setClock((value) => value + step);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [visible]);

  const seconds = durations[active] ?? 0;
  useEffect(() => {
    if (hovered || clock < seconds) return;
    setActive((index) => (index + 1) % durations.length);
    setClock(0);
  }, [clock, hovered, seconds, durations.length]);

  function open(index: number) {
    setActive(index);
    setClock(0);
  }

  return {
    ref,
    active,
    open,
    /** The time of a slide: the open one plays, the others rest at their end (Infinity). */
    time: (index: number) => (index === active && !reduced ? clock : Infinity),
    /** How far the open slide has played, from 0 to 1. */
    played: Math.min(clock / (seconds || 1), 1),
    /** For the section: the mouse over it holds a slide that ended. */
    hold: {
      onPointerEnter: (event: PointerEvent) => event.pointerType === 'mouse' && setHovered(true),
      onPointerLeave: () => setHovered(false),
    },
  };
}
