'use client';

import { useEffect, useRef, useState } from 'react';

import { APP_URL, GITHUB_URL, PRIVACY_URL } from '@/lib/links';
import { type Choice, createTracking, wayOf } from '@/lib/tracking';

import styles from './Tracking.module.css';

/** The footer's button, and the box with the choice. The box is always in the page, so that the chat's bubble keeps clear of it. */
export function Tracking({ siteKey }: { siteKey: string }) {
  const tracking = useRef<ReturnType<typeof createTracking>>(null);
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const current = createTracking({ win: window, siteKey, get: (...args) => fetch(...args) });
    tracking.current = current;
    let gone = false;
    void current.start().then((ask) => {
      if (ask && !gone) setOpen(true);
    });
    const onClick = (event: MouseEvent) => {
      // 0 is a click or the Enter key, 1 opens a new tab. The right button only opens a menu.
      if (event.button > 1 || !(event.target instanceof Element)) return;
      const link = event.target.closest<HTMLAnchorElement>('a[href]');
      const way = link && wayOf(link.href, { appUrl: APP_URL, githubUrl: GITHUB_URL });
      if (way) current.getStarted(way);
    };
    // Another tab changed the choice. A no is in the storage, which says so at once; a yes is a cookie, seen when this tab is in front again.
    const onOtherTab = () => {
      if (current.sync()) setOpen(false);
    };
    const onCopied = () => current.getStarted('install');
    document.addEventListener('click', onClick, true);
    document.addEventListener('auxclick', onClick, true);
    window.addEventListener('madison:install-copied', onCopied);
    window.addEventListener('storage', onOtherTab);
    document.addEventListener('visibilitychange', onOtherTab);
    return () => {
      gone = true;
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('auxclick', onClick, true);
      window.removeEventListener('madison:install-copied', onCopied);
      window.removeEventListener('storage', onOtherTab);
      document.removeEventListener('visibilitychange', onOtherTab);
    };
  }, [siteKey]);

  const choose = (choice: Choice) => {
    tracking.current?.choose(choice);
    setOpen(false);
  };

  const reopen = () => {
    setOpen(true);
    window.requestAnimationFrame(() => box.current?.focus());
  };

  return (
    <>
      <button type="button" className={styles.reopen} onClick={reopen}>
        Cookies
      </button>
      <div ref={box} className={`${styles.box} light`} role="region" aria-label="Cookies" tabIndex={-1} hidden={!open}>
        <p>
          We use cookies to measure our ads. <a href={PRIVACY_URL}>Privacy policy</a>
        </p>
        <div className={styles.answers}>
          <button type="button" onClick={() => choose('no')}>
            Decline
          </button>
          <button type="button" onClick={() => choose('yes')}>
            Accept
          </button>
        </div>
      </div>
    </>
  );
}
