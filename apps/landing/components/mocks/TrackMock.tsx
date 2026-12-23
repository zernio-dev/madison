import {
  ArrowsClockwise,
  CaretDown,
  CaretLeft,
  CaretRight,
  CaretUp,
  ChatText,
  Coins,
  CursorClick,
  DotsThree,
  Eye,
  Info,
  Receipt,
  SlidersHorizontal,
  Target,
  Wallet,
} from '@phosphor-icons/react/dist/ssr';
import type { Icon } from '@phosphor-icons/react';
import { memo } from 'react';

import { COLORS, Chip, Dot, IconButton, PlatformLogo, Tab, figure, progress, reveal, typed } from '@/components/mocks/parts';

const ICON = 9.84;

/** How long the Track screen plays before the next tab, in seconds. */
export const TRACK_SECONDS = 8.5;

/** When the hourly check runs again, and when it is done, in seconds. */
const RUN = { from: 5.6, to: 6.8 };

/** When "Fix with Madison" of the first action lights up, as if pressed: the chat is the next tab. */
const PRESSED_AT = 7.5;

/** The open problems by severity, in the order of the ring. */
const SEVERITIES: [string, number, string][] = [
  ['critical', 5, COLORS.critical],
  ['warning', 15, COLORS.warning],
  ['info', 10, COLORS.info],
];
const OPEN = 30;

type Action = {
  platform: 'google' | 'meta';
  campaign: string;
  title: string;
  why: string;
  severity: 'Critical' | 'Warning';
  age: string;
  button: string;
};

const ACTIONS: Action[] = [
  {
    platform: 'google',
    campaign: 'Non-brand search',
    title: 'Pause the broad keyword "bikes"',
    why: 'Has already spent twice its daily budget',
    severity: 'Critical',
    age: '2h',
    button: 'Fix with Madison',
  },
  {
    platform: 'google',
    campaign: 'Brand search',
    title: 'Set a maximum click price of €2.00',
    why: 'Paid €4.65 a click, 3.1x its usual',
    severity: 'Critical',
    age: '2h',
    button: 'Fix with Madison',
  },
  {
    platform: 'google',
    campaign: 'Best sellers',
    title: 'Gets clicks but no conversions',
    why: '640 clicks and no conversions in 2 days',
    severity: 'Critical',
    age: '19h',
    button: 'Ask Madison',
  },
  {
    platform: 'meta',
    campaign: 'Spring sale',
    title: 'Add two new videos',
    why: 'The current ads are 60 days old',
    severity: 'Warning',
    age: '1d',
    button: 'Fix with Madison',
  },
];

/** The problems of each check: [label, [colour, count]]. */
const CHECKS: [string, [string, number][]][] = [
  [
    'Ad frequency',
    [
      [COLORS.critical, 4],
      [COLORS.warning, 2],
    ],
  ],
  [
    'Wasted keywords',
    [
      [COLORS.critical, 1],
      [COLORS.warning, 5],
    ],
  ],
  [
    'Off-brand keywords',
    [
      [COLORS.warning, 3],
      [COLORS.info, 2],
    ],
  ],
  ['Budget limits', [[COLORS.info, 4]]],
  ['Wasted search terms', [[COLORS.warning, 3]]],
  [
    '3 other checks',
    [
      [COLORS.warning, 2],
      [COLORS.info, 4],
    ],
  ],
];
const MOST_PROBLEMS = 6;

const FIGURES: { icon: Icon; label: string; value: number; format?: Parameters<typeof figure>[2] }[] = [
  { icon: Wallet, label: 'Spend', value: 3000, format: { prefix: '€' } },
  { icon: Target, label: 'Conversions', value: 600 },
  { icon: Receipt, label: 'CPA', value: 5, format: { prefix: '€', decimals: 2 } },
  { icon: Coins, label: 'CPC', value: 0.25, format: { prefix: '€', decimals: 2 } },
  { icon: CursorClick, label: 'Clicks', value: 12000 },
  { icon: Eye, label: 'Impressions', value: 480000 },
];

const READ = 'One campaign brings most of the conversions';

/** The ring of open problems. It draws itself as `p` goes to 1. */
function Ring({ p }: { p: number }) {
  const size = 138;
  const width = 4.92;
  const radius = (size - width) / 2;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  return (
    <div className="m-ring">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        {SEVERITIES.map(([label, count, color]) => {
          const length = (count / OPEN) * circumference;
          const drawn = Math.max(0, length * p - 2.4);
          const circle = (
            <circle
              key={label}
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke={color}
              strokeWidth={width}
              strokeDasharray={`${drawn} ${circumference - drawn}`}
              strokeDashoffset={-offset * p}
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
            />
          );
          offset += length;
          return circle;
        })}
      </svg>
      <span className="m-ring__middle">
        <span className="m-t-muted">Fix now</span>
        <span className="m-ring__count">{figure(5, p)}</span>
        <span className="m-t-muted">critical</span>
      </span>
    </div>
  );
}

function ActionRow({ action, t, start, pressed }: { action: Action; t: number; start: number; pressed: boolean }) {
  return (
    <div className="m-action" style={reveal(t, start)}>
      <PlatformLogo platform={action.platform} size={18.45} />
      <span className="m-action__text">
        <span className="m-t-muted">{action.campaign}</span>
        <span className="m-t-value">{action.title}</span>
        <span className="m-t-muted">{action.why}</span>
      </span>
      <span className={`m-pill m-pill--${action.severity.toLowerCase()}`}>{action.severity}</span>
      <span className="m-t-muted m-action__age">{action.age}</span>
      <Chip icon={<ChatText size={8.61} />} className={`m-action__button${pressed ? ' m-action__button--pressed' : ''}`}>
        {action.button}
      </Chip>
    </div>
  );
}

/**
 * Madison's Monitoring page: the ring of open problems with what to do about them, then the feed with the daily report and
 * the problems by check (Figma: Madison / Monitoring). It is a little narrower than the page, so that the buttons of the
 * actions are inside the box of the landing. It fills in as it plays: the ring draws itself, the actions arrive, the report
 * is written, the hourly check runs again, and the first action is pressed.
 */
export const TrackMock = memo(function TrackMock({ t }: { t: number }) {
  const ring = progress(t, 0.5, 1.3);
  const figures = progress(t, 3.3, 1);
  const running = t >= RUN.from && t < RUN.to;

  return (
    <div className="m-screen m-track">
      <div className="m-row m-gap-5" style={reveal(t, 0.05)}>
        <Chip className="m-t-body">All</Chip>
        <span className="m-platform">
          <PlatformLogo platform="google" size={11.07} /> Google Ads
        </span>
        <span className="m-platform">
          <PlatformLogo platform="meta" size={11.07} /> Meta Ads
        </span>
        <span className="m-spacer" />
        <span className="m-t-muted">{t >= RUN.to ? 'Updated 11:07' : 'Updated 10:07'}</span>
        <Chip icon={<Dot color={running ? COLORS.warning : COLORS.ok} />} className="m-t-body">
          {running ? 'Checks running' : 'Checks'}
        </Chip>
        <IconButton framed>
          <ArrowsClockwise size={8.61} className={running ? 'c-spin' : undefined} />
        </IconButton>
      </div>

      <div className="m-row m-gap-7 m-stretch">
        <div className="m-card m-overview" style={reveal(t, 0.25)}>
          <span className="m-t-title">You have {OPEN} open problems</span>
          <span className="m-t-muted">The next check is at {t >= RUN.to ? '12:07' : '11:07'}.</span>
          <Ring p={ring} />
          <span className="m-legend">
            {SEVERITIES.map(([label, count, color]) => (
              <span key={label} className="m-row m-gap-4">
                <Dot color={color} />
                <span className="m-t-muted">
                  <span className="m-legend__count">{figure(count, ring)}</span> {label}
                </span>
              </span>
            ))}
          </span>
        </div>

        <div className="m-card m-grow" style={reveal(t, 0.4)}>
          <div className="m-row m-gap-5 m-card__title">
            <span className="m-t-label">Recommended actions</span>
            <Info size={ICON} className="m-c-muted" />
            <span className="m-count">21</span>
          </div>
          {ACTIONS.map((action, index) => (
            <ActionRow
              key={action.title}
              action={action}
              t={t}
              start={0.9 + index * 0.3}
              pressed={index === 0 && t >= PRESSED_AT && t < TRACK_SECONDS}
            />
          ))}
          <div className="m-row m-pages">
            <span className="m-t-muted m-grow">1–4 of 21</span>
            <IconButton>
              <CaretLeft size={ICON} className="m-c-placeholder" />
            </IconButton>
            <IconButton>
              <CaretRight size={ICON} />
            </IconButton>
          </div>
        </div>
      </div>

      <div className="m-tabs" style={reveal(t, 2.3)}>
        <Tab active>Feed</Tab>
        <Tab>Keywords</Tab>
        <Tab>Signals</Tab>
        <Tab>Changes</Tab>
        <Tab>Runs</Tab>
      </div>
      <div className="m-row m-gap-5" style={reveal(t, 2.45)}>
        <Chip>
          Last 30 days <CaretDown size={ICON} />
        </Chip>
        <Chip icon={<SlidersHorizontal size={8.61} />}>Filters</Chip>
        <span className="m-spacer" />
        <IconButton>
          <DotsThree size={ICON} weight="bold" />
        </IconButton>
      </div>

      <div className="m-row m-gap-7 m-feed">
        <div className="m-card m-grow" style={reveal(t, 2.7, 0.6, 10)}>
          <div className="m-report__head">
            <PlatformLogo platform="meta" size={18.45} />
            <span className="m-col m-grow">
              <span className="m-t-value">Daily report</span>
              <span className="m-t-muted">Wed 9 Dec · figures 30 Nov to 6 Dec</span>
            </span>
            <CaretUp size={ICON} className="m-c-muted" />
          </div>
          <div className="m-report__body">
            <div className="m-col m-gap-10 m-grow">
              {/* The whole sentence holds its place, so the card does not grow as it is written. */}
              <span className="m-t-read m-typed">
                <span className="m-typed__ghost">{READ}</span>
                <span className="m-typed__text">{typed(READ, t, 3.2, 45)}</span>
              </span>
              <div className="m-col m-gap-5" style={reveal(t, 4.3)}>
                <span className="m-t-label">Actions</span>
                <div className="m-step">
                  <span className="m-c-muted">1</span>
                  <span className="m-col">
                    <span className="m-t-label">Add two new videos</span>
                    <span className="m-t-muted">Fresh ads · Spring sale</span>
                    <span className="m-c-muted">The current ads are 60 days old and clicks cost more.</span>
                  </span>
                </div>
              </div>
              <div className="m-col m-gap-5" style={reveal(t, 4.6)}>
                <span className="m-t-label">Worth noticing</span>
                <span>Spring sale brought 500 of the 600 conversions.</span>
              </div>
            </div>
            <div className="m-tiles">
              {FIGURES.map(({ icon: TileIcon, label, value, format }) => (
                <span key={label} className="m-tile">
                  <span className="m-t-muted">{label}</span>
                  <span className="m-tile__value">
                    <TileIcon size={ICON} className="m-c-muted" />
                    {figure(value, figures, format)}
                  </span>
                </span>
              ))}
            </div>
          </div>
        </div>

        <div className="m-card m-by-check" style={reveal(t, 2.9, 0.6, 10)}>
          <span className="m-t-label m-card__title">Problems by check</span>
          {CHECKS.map(([label, bars], index) => {
            const grow = progress(t, 3.2 + index * 0.12, 0.8);
            const count = bars.reduce((sum, [, some]) => sum + some, 0);
            return (
              <span key={label} className="m-check">
                <span className="m-row m-between">
                  <span className="m-t-body">{label}</span>
                  <span className="m-t-label">{figure(count, grow)}</span>
                </span>
                <span className="m-row m-check__track">
                  {bars.map(([color, some]) => (
                    <span key={color} className="m-bar" style={{ background: color, width: `${(some / MOST_PROBLEMS) * 100 * grow}%` }} />
                  ))}
                </span>
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
});
