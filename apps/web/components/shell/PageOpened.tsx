'use client';

import { useEffect } from 'react';

import { PAGE_OPENED } from '@/libs/missing-file';

/** Tells the script in the head that the page is alive (libs/missing-file.ts). A page that broke while it opened never gets here. */
export function PageOpened() {
  useEffect(() => {
    window.dispatchEvent(new Event(PAGE_OPENED));
  }, []);
  return null;
}
