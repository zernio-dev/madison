import type { CSSProperties } from 'react';
import { cn } from '@/libs/utils/cn';

/** The tab icon (`app/icon.svg`: the cat head, white on a dark tile), with its path bytes and colours unchanged. A test keeps the two equal. */
export const TAB_ICON_PATH =
  'M493.43,611.59c65.25,0,118.15-52.9,118.15-118.16v-106.82c-17.82-37.75-47.54-71.19-85.72-97.68l2.38-153.73c-1.49-22.08-27.26-33.3-44.44-19.36l-112.81,113.98c-19.6-2.86-39.82-4.37-60.51-4.37-27.28,0-53.76,2.61-79.04,7.5l2.99-1.46-93.83-102.31c-16.92-15.35-40.08-22.63-43,.04l-15.04,168.92C42.99,328.74,13.99,367.26,0,410.3v83.13c0,65.26,52.9,118.16,118.15,118.16h375.28ZM460.34,297.21c17.08,19.86,36.55,52.54,36.55,98.28s-19.49,77.46-36.55,96.42c-17.71-18.93-37.97-50.61-37.97-96.42s20.23-78.44,37.97-98.28ZM307.74,297.21c17.04,19.86,36.47,52.54,36.47,98.28s-19.44,77.46-36.47,96.42c-17.68-18.93-37.88-50.6-37.88-96.42s20.19-78.45,37.88-98.28Z';

/** The browser tab's cat icon, where the empty chat greets the user: the same file's art in light and dark. */
export function TabIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 611.59 611.59" aria-hidden className={cn('shrink-0', className)}>
      <rect width="611.59" height="611.59" rx="118.15" fill="#1a1a1a" />
      <path fill="#fff" d={TAB_ICON_PATH} />
    </svg>
  );
}

/** The box around the cat of TAB_ICON_PATH (x 0 to 611.58, y 109.70 to 611.59), square so the cat sits centred in an icon slot. */
export const CAT_VIEW_BOX = '0 54.85 611.59 611.59';

/** The cat of the tab icon alone, with no tile, in the text colour: where the whole name does not fit (the folded sidebar). */
export function CatMark({ className }: { className?: string }) {
  return (
    <svg viewBox={CAT_VIEW_BOX} fill="none" aria-hidden className={cn('shrink-0 text-foreground', className)}>
      <path d={TAB_ICON_PATH} fill="currentColor" />
    </svg>
  );
}

/** A one-colour brand file from `public/`, drawn in the text colour through it as a mask so it follows light and dark. Size it by height. */
export function BrandArt({ src, ratio, title, className }: { src: string; ratio: number; title?: string; className?: string }) {
  const mask = `url(${src}) center / contain no-repeat`;
  const style: CSSProperties = { aspectRatio: ratio, mask, WebkitMask: mask };
  return (
    <span
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      className={cn('inline-block w-auto shrink-0 bg-current text-foreground', className)}
      style={style}
    />
  );
}

/** The whole name, "MADISON". */
export function MadisonLogo({ className, title }: { className?: string; title?: string }) {
  return <BrandArt src="/brand/madison-wordmark.svg" ratio={808.95 / 91.14} title={title} className={className} />;
}

/** "Powered by zernio", said where Madison introduces itself (the sign-in page), never in the app's own chrome. */
export function PoweredByZernio({ className }: { className?: string }) {
  return <BrandArt src="/brand/powered-by-zernio.svg" ratio={798.61 / 91.1} title="Powered by Zernio" className={className} />;
}
