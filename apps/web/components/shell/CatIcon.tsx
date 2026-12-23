'use client';

import { motion, type SVGMotionProps } from 'motion/react';
import type { Ref } from 'react';

import { cn } from '@/libs/utils/cn';

import { CAT_EYES, CAT_HEAD } from './MadisonMark';

type Moves = Pick<SVGMotionProps<SVGGElement>, 'style' | 'animate' | 'transition' | 'initial'>;

/** The cat goes on past the edges of the tile, so no gap opens beside or under it when the head turns. */
const BODY = 'M0,410.3L-60,590V800H672V515L611.58,386.61Z';
/** The eyes sit a little lower than in `app/icon.svg`: the head has room to move in the tile, and the look stays centred. */
const EYES_DROP = 33;
/** How far the eyes go to each side, in the units of the drawing (611 wide). They sit right of the middle, so less that way. */
export const EYES_REACH = { left: 72, right: 22 };
/** The head turns from its neck, at the foot of the tile. */
const NECK = { originX: 0.5, originY: 0.72 };

/**
 * The tab icon, the white cat in its dark tile, in parts that move: the head, both eyes, and the lids. The tile stays still and cuts
 * what goes past its edge. The same colours in light and dark, as the icon has, with a
 * hairline around it: the white cat would run into a light page, and the dark tile into a dark one.
 */
export function CatIcon({
  ref,
  head,
  eyes,
  lids,
  className,
}: {
  ref?: Ref<SVGSVGElement>;
  head?: Moves;
  eyes?: Moves;
  lids?: Moves;
  className?: string;
}) {
  return (
    <svg
      ref={ref}
      viewBox="0 0 611.59 611.59"
      aria-hidden
      className={cn('shrink-0 overflow-hidden rounded-[19.32%] bg-[#1a1a1a] ring-1 ring-border', className)}
    >
      <motion.g {...head} style={{ ...NECK, ...head?.style }}>
        <path d={BODY} fill="#fff" />
        <path d={CAT_HEAD} fill="#fff" />
        <g transform={`translate(0 ${EYES_DROP})`}>
          <motion.g {...eyes}>
            {CAT_EYES.map((eye) => (
              <motion.g key={eye} {...lids}>
                <path d={eye} fill="#1a1a1a" />
              </motion.g>
            ))}
          </motion.g>
        </g>
      </motion.g>
    </svg>
  );
}
