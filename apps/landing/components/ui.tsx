import type { ReactNode } from 'react';

import { ZernioLogo } from '@/components/BrandMarks';
import { SIGN_IN_URL } from '@/lib/links';

/**
 * The Madison wordmark, drawn from public/brand/madison-wordmark.svg as a mask, so one file serves the dark hero
 * (white) and the light page (dark): it takes the colour of the text around it.
 */
export function Wordmark({ className = '' }: { className?: string }) {
  return <span role="img" aria-label="Madison" className={`wordmark ${className}`} />;
}

/** The pixel-font arrow of the Link button (Figma: Button, Variant=Link). */
function PixelArrow() {
  return (
    <svg className="link-btn__arrow" width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M10.6667 8.66667V7.33333H9.33333V8.66667H10.6667ZM9.33333 7.33333V6H8V7.33333H9.33333ZM9.33333 10V8.66667H8V10H9.33333ZM8 6V4.66667H6.66667V6H8ZM8 11.3333V10H6.66667V11.3333H8ZM6.66667 4.66667V3.33333H5.33333V4.66667H6.66667ZM6.66667 12.6667V11.3333H5.33333V12.6667H6.66667Z" />
    </svg>
  );
}

/** The way into the cloud, as the app's login page has it: the one filled button of the page, and it always goes to the cloud. */
export function ZernioButton() {
  return (
    <a href={SIGN_IN_URL} className="btn btn--zernio" aria-label="Log in with Zernio">
      <span className="btn__words">
        Log in with <ZernioLogo />
      </span>
    </a>
  );
}

/** Link: quiet text with its arrow. */
export function LinkButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} className="link-btn">
      <span>{children}</span>
      <PixelArrow />
    </a>
  );
}
