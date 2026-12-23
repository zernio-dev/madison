'use client';

import { useEffect } from 'react';

import { loadChat, setBubbleInTheWay } from '@/lib/crisp';

const FIRST_INTERACTIONS = ['pointerdown', 'keydown', 'scroll'] as const;

/** With no interaction, the chat loads this long after the page. */
const QUIET_MS = 5_000;

/** The corner of the screen that Crisp's bubble takes, with some room around it. */
const BUBBLE = { width: 92, height: 124 };

/** What the bubble must never cover: the page's own links and buttons, the install command, and the footer's line. */
const KEEP_CLEAR = ':is(header, main, footer) :is(a, button, .install), .footer li';

/**
 * Loads the support chat late, so that the page is not slower for it: when the browser is idle after the first interaction,
 * or a few seconds after the page. It also takes the bubble away while a button is under it (on a phone the buttons are
 * as wide as the screen).
 */
export function SupportChat() {
  useEffect(() => {
    let timer = 0;
    const idle = () => {
      stop();
      if ('requestIdleCallback' in window) window.requestIdleCallback(() => void loadChat(), { timeout: 2_000 });
      else timer = globalThis.setTimeout(() => void loadChat(), 200) as unknown as number;
    };
    const wait = () => {
      timer = window.setTimeout(idle, QUIET_MS);
    };
    const stop = () => {
      window.clearTimeout(timer);
      window.removeEventListener('load', wait);
      for (const name of FIRST_INTERACTIONS) window.removeEventListener(name, idle);
    };
    for (const name of FIRST_INTERACTIONS) window.addEventListener(name, idle, { passive: true });
    if (document.readyState === 'complete') wait();
    else window.addEventListener('load', wait);
    return stop;
  }, []);

  useEffect(() => {
    let observer: IntersectionObserver | undefined;
    const watch = () => {
      observer?.disconnect();
      const under = new Set<Element>();
      const { clientWidth, clientHeight } = document.documentElement;
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) under.add(entry.target);
            else under.delete(entry.target);
          }
          setBubbleInTheWay(under.size > 0);
        },
        { rootMargin: `${BUBBLE.height - clientHeight}px 0px 0px ${BUBBLE.width - clientWidth}px` },
      );
      for (const element of document.querySelectorAll(KEEP_CLEAR)) observer.observe(element);
    };
    watch();
    window.addEventListener('resize', watch);
    return () => {
      window.removeEventListener('resize', watch);
      observer?.disconnect();
    };
  }, []);

  return null;
}
