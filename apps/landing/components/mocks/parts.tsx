import type { ReactNode } from 'react';

/**
 * Small pieces of Madison's own interface, drawn for the screens of "What it does". They copy the product's look at the
 * scale of the Figma frames (a 12px text there is 7.4px here); they are pictures, not working controls.
 */

export function Chip({ icon, children, className = '' }: { icon?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <span className={`m-chip ${className}`}>
      {icon}
      {children}
    </span>
  );
}

export function IconButton({ children, framed = false }: { children: ReactNode; framed?: boolean }) {
  return <span className={`m-icon-btn${framed ? ' m-icon-btn--framed' : ''}`}>{children}</span>;
}

export function Tab({ children, active = false }: { children: ReactNode; active?: boolean }) {
  return <span className={`m-tab${active ? ' m-tab--active' : ''}`}>{children}</span>;
}

export function Dot({ color, size = 4.92 }: { color: string; size?: number }) {
  return <span className="m-dot" style={{ background: color, width: size, height: size }} />;
}

/** A grey bar in the place of a text that nobody needs to read. It is as high as a line of the text; `width` is in em. */
export function Bone({ width }: { width: number }) {
  return <span className="bone" style={{ width: `${width}em` }} />;
}

export function PlatformLogo({ platform, size }: { platform: 'google' | 'meta'; size?: number }) {
  return (
    <img
      className="m-logo"
      src={platform === 'google' ? '/landing/google-ads.webp' : '/landing/meta.webp'}
      alt=""
      width={12}
      height={12}
      style={size ? { width: size, height: size } : undefined}
    />
  );
}

/** The colours of the product's charts and severities. */
export const COLORS = {
  critical: '#f1555a',
  warning: '#ffb833',
  info: '#3d98ff',
  ok: '#2ec4a6',
};

/*
 * The screens are animated from one clock: `t`, the seconds since their tab opened (Features). Each part reads where it
 * is on that clock with the helpers below, so the whole screen stops, restarts and ends together. A screen that is not
 * playing gets `t = Infinity`: everything at its end.
 */

/** How far a part is through its move, 0 to 1, from `start` for `duration` seconds, easing out. */
export function progress(t: number, start: number, duration = 0.5) {
  if (t <= start) return 0;
  if (duration <= 0 || t >= start + duration) return 1;
  const x = (t - start) / duration;
  return 1 - (1 - x) ** 3;
}

/** A part that comes in: it fades in and rises a few pixels. */
export function reveal(t: number, start: number, duration = 0.5, rise = 4) {
  const p = progress(t, start, duration);
  return { opacity: p, transform: p === 1 ? undefined : `translateY(${((1 - p) * rise).toFixed(2)}px)` };
}

/** The first characters of `text` that a stream has written by `t`, at `perSecond` characters a second. */
export function typed(text: string, t: number, start: number, perSecond = 90) {
  if (t <= start) return '';
  return text.slice(0, Math.floor((t - start) * perSecond));
}

/** A figure counting up to `value` as `p` goes from 0 to 1, written as the product writes it. */
export function figure(value: number, p: number, { prefix = '', suffix = '', decimals = 0 } = {}) {
  const shown = (value * p).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return `${prefix}${shown}${suffix}`;
}
