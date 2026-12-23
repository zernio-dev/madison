'use client';

import { useEffect } from 'react';

/**
 * Two things that follow the scroll, set on <html> for globals.css:
 *
 * - `data-scrolled`: the colour past the ends of the page, when a scroll bounces, is the background of <html>, one
 *   colour for both ends. So it is pure black over the first screen (the hero) and the footer's dark below.
 * - `data-nav`: on a phone the navbar stays at the top, and takes the theme of what is under it: dark over the hero and
 *   the footer, light over the sections between.
 */
export function ScrollTheme() {
  useEffect(() => {
    const root = document.documentElement;
    const update = () => {
      root.dataset.scrolled = window.scrollY > window.innerHeight ? 'past-hero' : 'top';
      const nav = document.querySelector('.nav');
      const under = nav ? nav.getBoundingClientRect().bottom / 2 : 0;
      const hero = document.querySelector('.hero')?.getBoundingClientRect();
      const footer = document.querySelector('.footer')?.getBoundingClientRect();
      const dark = (hero !== undefined && hero.bottom > under) || (footer !== undefined && footer.top < under);
      root.dataset.nav = dark ? 'dark' : 'light';
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);

  return null;
}
