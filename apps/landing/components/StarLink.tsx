'use client';

import { useEffect, useRef, useState } from 'react';

import { GithubMark } from '@/components/BrandMarks';
import { GITHUB_URL } from '@/lib/links';
import { MAX_WAIT_MS, REFRESH_MS, freshStars, githubStars, shortCount, visitStorage } from '@/lib/stars';

/** The star of pixelarticons 2.4.2 (MIT, the set of PixelIcon.tsx), filled: its outline with the inside drawn too. */
const PIXEL_STAR =
  'M11 1h2v2h-2zM9 3h6v4H9zM1 7h22v4H1zM3 11h18v2H3zM5 13h14v3H5zM3 16h18v2H3zM3 18h7v2H3zm11 0h7v2h-7zM3 20h5v2H3zm13 0h5v2h-5z';

function StarMark({ bump }: { bump: number }) {
  return (
    <svg
      key={bump}
      className={bump ? 'nav__star-mark is-bumped' : 'nav__star-mark'}
      aria-hidden
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="currentColor"
      shapeRendering="crispEdges"
    >
      <path d={PIXEL_STAR} />
    </svg>
  );
}

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

/** One digit of the number: the ten digits in a column, moved so that `digit` shows. The move is the roll (globals.css). */
function Wheel({ digit }: { digit: number }) {
  return (
    <span className="nav__wheel">
      <span className="nav__reel" style={{ transform: `translateY(${-digit * 10}%)` }}>
        {DIGITS.map((d) => (
          <span key={d}>{d}</span>
        ))}
      </span>
    </span>
  );
}

/**
 * The number as wheels that roll, like an odometer. It first draws the shape of the number in zeros and then the number, so the
 * first number rolls up too. The places count from the right: a new digit at the left does not restart the others.
 */
function RollingCount({ stars }: { stars: number }) {
  const [shown, setShown] = useState<number | null>(null);
  const [bump, setBump] = useState(0);
  const last = useRef<number | null>(null);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (last.current !== null && stars > last.current) setBump((n) => n + 1);
      last.current = stars;
      setShown(stars);
    });
    return () => cancelAnimationFrame(frame);
  }, [stars]);

  const chars = (shown === null ? shortCount(stars).replace(/\d/g, '0') : shortCount(shown)).split('');
  return (
    <span className="nav__stars">
      <StarMark bump={bump} />
      <span className="nav__count" aria-hidden>
        {chars.map((c, i) => {
          const place = chars.length - i;
          return /\d/.test(c) ? <Wheel key={place} digit={Number(c)} /> : <span key={place}>{c}</span>;
        })}
      </span>
    </span>
  );
}

/**
 * The navbar's link to the code, with the number of its stars when GitHub gives one. The number makes the link wider, so the link stays
 * hidden for a moment (globals.css) and shows with the answer. An answer after that moment changes nothing: the next page has the number.
 * Once shown, the number stays live: the page asks again every REFRESH_MS while it is shown, and the digits roll to the new number.
 */
export function StarLink() {
  const [stars, setStars] = useState<number | null>(null);
  const [isReady, setReady] = useState(false);
  const link = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    let open = true;
    void githubStars(visitStorage()).then((count) => {
      if (!open || !link.current || getComputedStyle(link.current).opacity !== '0') return;
      setStars(count);
      setReady(true);
    });
    return () => {
      open = false;
    };
  }, []);

  const isLive = stars !== null;
  useEffect(() => {
    if (!isLive) return;
    let open = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asking = false;
    let lastAsk = Date.now();
    // After a refusal (most often GitHub's hourly limit), each wait is twice as long, up to MAX_WAIT_MS.
    let wait = REFRESH_MS;
    const later = () => {
      clearTimeout(timer);
      if (open && !asking && document.visibilityState === 'visible') timer = setTimeout(refresh, Math.max(0, lastAsk + wait - Date.now()));
    };
    const refresh = async () => {
      asking = true;
      lastAsk = Date.now();
      const count = await freshStars(visitStorage());
      asking = false;
      wait = count === null ? Math.min(wait * 2, MAX_WAIT_MS) : REFRESH_MS;
      if (open && count !== null) setStars(count);
      later();
    };
    // A tab shown again asks at once only when its last question is old enough: switching tabs does not spend GitHub's limit.
    const onVisibility = () => (document.visibilityState === 'visible' ? later() : clearTimeout(timer));
    later();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      open = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isLive]);

  const label = stars === null ? 'Star on GitHub' : `Star on GitHub, ${stars.toLocaleString('en-US')} ${stars === 1 ? 'star' : 'stars'}`;
  return (
    <a
      ref={link}
      href={GITHUB_URL}
      className={`nav__github${isReady ? ' is-ready' : ''}${stars === null ? '' : ' has-stars'}`}
      aria-label={label}
    >
      <GithubMark size={20} />
      <span className="nav__star">
        Star<span className="nav__on-github"> on GitHub</span>
      </span>
      {stars !== null && <RollingCount stars={stars} />}
    </a>
  );
}
