'use client';

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

/**
 * A picture drawn at the size of its Figma frame (`width` × `height`), scaled to the width of its box and centred. It
 * grows no larger than `maxScale`, so a wide box shows it bigger but not blown up. `--scene-scale` is its scale, for a part
 * that keeps a size of the page.
 */
export function FitScene({
  width,
  height,
  maxScale = 1.5,
  className = '',
  children,
}: {
  width: number;
  height: number;
  maxScale?: number;
  className?: string;
  children: ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ scale: number; left: number } | null>(null);

  useEffect(() => {
    const box = boxRef.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const scale = Math.min(box.clientWidth / width, maxScale);
      setFit({ scale, left: (box.clientWidth - width * scale) / 2 });
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [width, maxScale]);

  return (
    <div
      ref={boxRef}
      className={`scene ${className}`}
      style={fit === null ? { aspectRatio: `${width} / ${height}` } : { height: height * fit.scale }}
      aria-hidden="true"
    >
      <div
        className="scene__canvas"
        style={
          fit === null
            ? { width, height, visibility: 'hidden' }
            : ({ width, height, left: fit.left, transform: `scale(${fit.scale})`, '--scene-scale': fit.scale } as CSSProperties)
        }
      >
        {children}
      </div>
    </div>
  );
}
