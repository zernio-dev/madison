'use client';

import { ArrowRight, ChartLineUp, Info } from '@phosphor-icons/react/dist/ssr';
import { useCallback, useEffect, useRef, useState } from 'react';

import { HeroCat } from '@/components/HeroCat';
import { Bone, COLORS, PlatformLogo, figure, progress, reveal, typed } from '@/components/mocks/parts';
import type { CatPhase } from '@/components/useLiveCat';

/** The checks with the most problems, as in the Track screen of "What it does": [label, count, [colour, width]]. */
const CHECKS: [string, number, [string, number][]][] = [
  [
    'Ad frequency',
    6,
    [
      [COLORS.critical, 45],
      [COLORS.warning, 23],
    ],
  ],
  [
    'Wasted keywords',
    6,
    [
      [COLORS.critical, 11],
      [COLORS.warning, 57],
    ],
  ],
  [
    'Off-brand keywords',
    5,
    [
      [COLORS.warning, 34],
      [COLORS.info, 23],
    ],
  ],
];

const ALERT = 'Brand search spent 2.1× its usual';

/**
 * When each card comes in, in seconds from the start of the cat's intro: one at a time, once the cat has opened its eyes.
 */
const AT = { checks: 1.5, google: 2.7, meta: 3.9, alert: 5.1 };

/** The width of the cat, in pixels, at which the cards have their own size. */
const CAT_WIDTH = 662;

/** When the last card has written its message and the clock stops. */
const END = 8.5;

/**
 * The cat of the hero, with what it watches around it: the problems of the checks, the figures of each ad account and a
 * message to the person. The cards come in once the cat has opened its eyes, while it looks to each side, on the clock of
 * the screens of "What it does" (mocks/parts). With reduced motion they are simply there.
 */
export function HeroStage() {
  const [t, setT] = useState(0);
  const [started, setStarted] = useState(false);
  const stage = useRef<HTMLDivElement>(null);

  // The cards grow and shrink with the cat, so the picture keeps its proportions on any screen (globals.css: --scale).
  useEffect(() => {
    const element = stage.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? CAT_WIDTH;
      // Never much smaller than their own size: below that the checks would not be read.
      element.style.setProperty('--scale', Math.max(width / CAT_WIDTH, 0.9).toFixed(3));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const onPhase = useCallback((phase: CatPhase) => {
    if (phase === 'waiting') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) setT(Infinity);
    else setStarted(true);
  }, []);

  useEffect(() => {
    if (!started) return;
    let frame = 0;
    const from = performance.now();
    const tick = (now: number) => {
      const seconds = (now - from) / 1000;
      setT(seconds >= END ? Infinity : seconds);
      if (seconds < END) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [started]);

  return (
    // A picture of what Madison watches, like the screens of "What it does": screen readers skip it.
    <div ref={stage} className="hero__stage" aria-hidden="true">
      <HeroCat onPhase={onPhase} />

      {/* Each card has its place around the cat (globals.css), and comes in on the clock. */}
      <div className="hero-orbit hero-orbit--checks">
        <div className="hero-card m-card m-panel hero-card--checks" style={reveal(t, AT.checks, 0.7, 10)}>
          <div className="m-panel__head">
            <span className="m-t-label">Problems by check</span>
            <Info size={9.84} className="m-c-muted" />
          </div>
          <div className="m-col m-gap-7">
            {CHECKS.map(([label, count, bars], index) => {
              const grow = progress(t, AT.checks + 0.3 + index * 0.15, 0.9);
              return (
                <div key={label} className="m-row m-gap-7">
                  <span className="m-t-body m-c-secondary" style={{ width: 86.11 }}>
                    {label}
                  </span>
                  <span className="m-row m-grow">
                    {bars.map(([color, width]) => (
                      <span key={color} className="m-bar" style={{ background: color, width: width * grow }} />
                    ))}
                  </span>
                  <span className="m-t-body" style={{ width: 12.3, textAlign: 'right' }}>
                    {figure(count, grow)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="hero-orbit hero-orbit--google">
        <Metric t={t} start={AT.google} platform="google" name="Google Ads" label="Conversions" value={800} />
      </div>

      <div className="hero-orbit hero-orbit--meta">
        <Metric t={t} start={AT.meta} platform="meta" name="Meta Ads" label="Spend" value={3000} prefix="€" />
      </div>

      <div className="hero-orbit hero-orbit--alert">
        <div className="hero-card hero-card--alert" style={reveal(t, AT.alert, 0.7, 10)}>
          <span className="hero-card__icon">
            <ChartLineUp size={14} weight="bold" />
          </span>
          <p className="hero-card__message">
            {typed(ALERT, t, AT.alert + 0.4, 60)}
            {/* The whole message holds its place from the start, so the card does not grow while it is written. */}
            <span className="hero-card__rest">{ALERT.slice(typed(ALERT, t, AT.alert + 0.4, 60).length)}</span>
            <span className="hero-card__more" style={reveal(t, AT.alert + 1.1)}>
              <Bone width={13} />
            </span>
          </p>
          <span className="hero-card__action" style={reveal(t, AT.alert + 1.9)}>
            Review the change
            <ArrowRight size={11} weight="bold" />
          </span>
        </div>
      </div>
    </div>
  );
}

function Metric({
  t,
  start,
  platform,
  name,
  label,
  value,
  prefix = '',
}: {
  t: number;
  start: number;
  platform: 'google' | 'meta';
  name: string;
  label: string;
  value: number;
  prefix?: string;
}) {
  return (
    <div className="hero-card hero-card--metric" style={reveal(t, start, 0.7, 10)}>
      <div className="hero-card__head">
        <PlatformLogo platform={platform} />
        <span>{name}</span>
      </div>
      <div className="hero-card__metric">
        <span className="hero-card__label">{label}</span>
        <span className="hero-card__figure">{figure(value, progress(t, start + 0.2, 1.2), { prefix })}</span>
      </div>
    </div>
  );
}
