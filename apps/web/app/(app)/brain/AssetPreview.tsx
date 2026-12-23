'use client';

import { useState, type CSSProperties, type ReactNode } from 'react';
import { cn } from '@/libs/design-system';

/** What is behind the image, not the page's own colours. The checkerboard is two mid greys, so a white and a black logo both show on it. */
const BACKDROP_STYLE: CSSProperties = { background: 'repeating-conic-gradient(#a3a3a3 0% 25%, #bdbdbd 0% 50%) 0 0 / 16px 16px' };

function Loaded({ src, alt, className, fallback }: { src: string; alt: string; className?: string; fallback: ReactNode }) {
  const [broken, setBroken] = useState(false);
  if (broken) return fallback;
  return (
    <span style={BACKDROP_STYLE} className={cn('flex items-center justify-center overflow-hidden', className)}>
      {/* Always an img tag, also for SVG: there it cannot run a script. next/image would fetch it signed out. */}
      <img
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        onError={() => setBroken(true)}
        className={cn('size-full', src.endsWith('.svg') ? 'object-contain' : 'object-scale-down')}
      />
    </span>
  );
}

/** An image of the brain on a checkerboard; `fallback` when it does not load. A new `src` is tried afresh. */
export function AssetPreview(props: { src: string; alt: string; className?: string; fallback: ReactNode }) {
  return <Loaded key={props.src} {...props} />;
}
