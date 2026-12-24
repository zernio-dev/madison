'use client';

import { useEffect, useRef, useState } from 'react';

import { GithubMark } from '@/components/BrandMarks';
import { GITHUB_URL } from '@/lib/links';
import { githubStars, shortCount, visitStorage } from '@/lib/stars';

function StarMark() {
  return (
    <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 1.8l3.1 6.6 7.2.9-5.3 5 1.4 7.1L12 17.9l-6.4 3.5L7 14.3l-5.3-5 7.2-.9z" />
    </svg>
  );
}

/**
 * The navbar's link to the code, with the number of its stars when GitHub gives one. The number makes the link wider, so the link stays
 * hidden for a moment (globals.css) and shows with the answer. An answer after that moment changes nothing: the next page has the number.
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
      {stars !== null && (
        <span className="nav__stars">
          <StarMark />
          {shortCount(stars)}
        </span>
      )}
    </a>
  );
}
