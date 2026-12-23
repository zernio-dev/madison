'use client';

import { useEffect, useRef } from 'react';

import { EYES, EYES_AT } from '@/components/CatWordmark';
import { type CatPhase, useLiveCat } from '@/components/useLiveCat';

/**
 * The cat of the wordmark, large, at the bottom of the hero: it rises from below the edge, opens its eyes, looks to
 * each side, then its eyes follow the pointer (useLiveCat). Its round body runs on below the drawing, so the hero's
 * edge cuts it and a turn of the head never shows its bottom.
 */

/**
 * The ears of the brand file's cat, each edge run on along its slope into the body, so no ear ends in a straight cut. The body is a wide
 * oval under them, as wide at its middle as the hero's edge, where it is cut.
 */
const EARS = [
  'M621.05,53.13L593.07,29.7C592.05,28.85,590.82,28.4,589.52,28.4C586.71,28.4,584.33,30.5,583.99,33.29L580.73,60Z',
  'M612.85,53.13L640.86,29.7C641.87,28.85,643.1,28.4,644.41,28.4C647.22,28.4,649.6,30.5,649.94,33.29L653.21,60Z',
];
const BODY = { cx: 616.97, cy: 88.4, rx: 52.9, ry: 42.4 };

/** The eyes sit lower than in the wordmark, in the middle of the wide face. */
const EYES_DOWN = 8;

/** The ears and the body down to its widest line, where the hero ends, with room at the sides for a turn of the head. */
const VIEW = { x: 560, y: 25, width: 114, height: 64 };

/** In the units of the drawing: a little less than the footer's, the cat being much larger on screen. */
const LOOK = { x: 3.5, y: 2, tilt: 3 };

/** `onPhase` hears each step of the cat's life, so the cards around it can come in on its time (HeroStage). */
export function HeroCat({ className = '', onPhase }: { className?: string; onPhase?: (phase: CatPhase) => void }) {
  const ref = useRef<SVGSVGElement>(null);
  const live = useLiveCat(ref, { eyesAt: { x: EYES_AT.x, y: EYES_AT.y + EYES_DOWN }, viewBoxWidth: VIEW.width, ...LOOK });
  const phase = live['data-phase'];
  useEffect(() => onPhase?.(phase), [onPhase, phase]);

  return (
    <svg
      ref={ref}
      viewBox={`${VIEW.x} ${VIEW.y} ${VIEW.width} ${VIEW.height}`}
      aria-hidden="true"
      className={`cat-wordmark hero-cat ${className}`}
      {...live}
    >
      <g fill="currentColor" className="cat-wordmark__rise">
        <g className="cat-wordmark__head">
          {EARS.map((d) => (
            <path key={d.slice(0, 16)} d={d} />
          ))}
          <ellipse cx={BODY.cx} cy={BODY.cy} rx={BODY.rx} ry={BODY.ry} />
          <g transform={`translate(0 ${EYES_DOWN})`}>
            <g className="cat-wordmark__eyes">
              {EYES.map((d) => (
                <path key={d.slice(0, 16)} d={d} className="cat-wordmark__eye" />
              ))}
            </g>
          </g>
        </g>
      </g>
    </svg>
  );
}
