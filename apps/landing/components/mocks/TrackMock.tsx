import { CaretDown, CaretUp, ChatCircle, DotsThree, Eraser, Info, Play, ThumbsDown, ThumbsUp } from '@phosphor-icons/react/dist/ssr';
import { memo, type ReactNode } from 'react';

import { COLORS, Chip, Dot, IconButton, PlatformLogo, Tab, figure, progress, reveal, typed } from '@/components/mocks/parts';

const ICON = 9.84;

/** How long the Track screen plays before the next tab, in seconds. */
export const TRACK_SECONDS = 8.5;

type Metric = { label: string; value: number; prefix?: string; suffix?: string; decimals?: number };

/** Spend keeps coming in once the screen has settled: a few euros at a time, as the hourly figures arrive. */
function liveSpend(t: number) {
  return 8000 + Math.min(24, Math.max(0, Math.floor((t - 5.8) * 10)));
}

function Kpi({
  t,
  start,
  platform,
  name,
  metrics,
}: {
  t: number;
  start: number;
  platform: 'google' | 'meta';
  name: string;
  metrics: Metric[];
}) {
  const count = progress(t, start + 0.1, 1.2);
  return (
    <div className="m-card m-kpi" style={reveal(t, start)}>
      <div className="m-card__head">
        <span className="m-row m-gap-5">
          <PlatformLogo platform={platform} />
          <span className="m-t-label">{name}</span>
        </span>
        <span className="m-t-muted">30 Nov to 6 Dec</span>
      </div>
      <div className="m-kpi__metrics">
        {metrics.map(({ label, value, ...format }) => (
          <div key={label} className="m-kpi__metric">
            <span className="m-t-muted">{label}</span>
            <span className="m-t-figure">{figure(value, count, format)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function PanelHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="m-panel__head">
      <span className="m-t-label">{title}</span>
      <Info size={ICON} className="m-c-muted" />
      <span className="m-spacer" />
      {children}
      <IconButton>
        <DotsThree size={7.38} weight="bold" />
      </IconButton>
    </div>
  );
}

const CHECKS: [string, number, [string, number][]][] = [
  [
    'Ad frequency',
    6,
    [
      [COLORS.critical, 93.49],
      [COLORS.warning, 46.75],
    ],
  ],
  [
    'Wasted keywords',
    6,
    [
      [COLORS.critical, 23.37],
      [COLORS.warning, 116.86],
    ],
  ],
  [
    'Off-brand keywords',
    5,
    [
      [COLORS.warning, 70.12],
      [COLORS.info, 46.75],
    ],
  ],
  ['Budget limits', 4, [[COLORS.info, 93.49]]],
  ['Wasted search terms', 3, [[COLORS.warning, 70.12]]],
  [
    '3 other checks',
    6,
    [
      [COLORS.warning, 46.75],
      [COLORS.info, 93.49],
    ],
  ],
];

/** The runs of each schedule: [label, runs done, next run]. The hourly one runs once more while the screen plays. */
const SCHEDULE: [string, number, string][] = [
  ['Hourly', 6, 'next 10:15'],
  ['Daily', 7, 'next 07:30'],
  ['Weekly', 5, 'next Mon 07:40'],
];

/** When the hourly check runs again, in seconds. */
const NEW_RUN = 6.2;

/** The donut of open problems: 5 critical, 15 warning, 10 info. It draws itself as `p` goes to 1. */
function Donut({ p }: { p: number }) {
  const radius = 27.5;
  const circumference = 2 * Math.PI * radius;
  const parts: [string, number][] = [
    [COLORS.critical, 5],
    [COLORS.info, 10],
    [COLORS.warning, 15],
  ];
  const total = 30;
  let offset = 0;
  return (
    <div className="m-donut">
      <svg width="66.43" height="66.43" viewBox="0 0 66.43 66.43">
        {parts.map(([color, count]) => {
          const length = (count / total) * circumference;
          const drawn = Math.max(0, length * p - 1.5);
          const circle = (
            <circle
              key={color}
              cx="33.215"
              cy="33.215"
              r={radius}
              fill="none"
              stroke={color}
              strokeWidth="11"
              strokeDasharray={`${drawn} ${circumference - drawn}`}
              strokeDashoffset={-offset * p}
              transform="rotate(-90 33.215 33.215)"
            />
          );
          offset += length;
          return circle;
        })}
      </svg>
      <span className="m-donut__total">
        <span className="m-t-figure">{figure(total, p)}</span>
        <span className="m-t-tiny m-c-muted">open</span>
      </span>
    </div>
  );
}

const READ = 'Meta, 30 Nov to 6 Dec: 600 leads for 3,000 EUR, 500 from Spring sale; Repair voucher barely spends';

const BULLETS = [
  'The account spent 3,000 EUR for 600 leads from 30 Nov to 6 Dec, at 5.00 EUR per lead and 0.25 EUR per click.',
  'Spring sale brought 500 of the 600 leads, on 2,000 EUR, at 4.00 EUR per lead.',
  'Repair voucher spent 50 EUR and brought 5 leads; its daily budget is set far above what it uses.',
];

/**
 * Madison's home screen: the platform figures, the open problems, the checks and the feed (Figma: Madison / Home
 * dashboard). It fills in as it plays: the figures count up, the bars grow, the checks run and the daily report arrives.
 */
export const TrackMock = memo(function TrackMock({ t }: { t: number }) {
  const donut = progress(t, 1.0, 1.2);
  const reportCount = progress(t, 3.2, 0.9);
  const ran = t >= NEW_RUN;

  return (
    <div className="m-screen m-track">
      <p className="m-t-heading" style={reveal(t, 0.05)}>
        Good morning
      </p>
      <div className="m-row m-gap-7 m-stretch">
        <Kpi
          t={t}
          start={0.3}
          platform="google"
          name="Google Ads"
          metrics={[
            { label: 'Spend', value: t > 5.8 ? liveSpend(t) : 8000, prefix: '€' },
            { label: 'Conversions', value: 800 },
            { label: 'CPA', value: 10, prefix: '€', decimals: 2 },
            { label: 'CPC', value: 0.5, prefix: '€', decimals: 2 },
          ]}
        />
        <Kpi
          t={t}
          start={0.42}
          platform="meta"
          name="Meta Ads"
          metrics={[
            { label: 'Spend', value: 3000, prefix: '€' },
            { label: 'Leads', value: 600 },
            { label: 'CPC', value: 0.25, prefix: '€', decimals: 2 },
            { label: 'Cost per lead', value: 5, prefix: '€', decimals: 2 },
          ]}
        />
      </div>

      <div className="m-row m-gap-7 m-stretch">
        <div className="m-card m-panel" style={{ width: 157.46, flex: 'none', ...reveal(t, 0.9) }}>
          <PanelHeader title="Open problems" />
          <div className="m-row m-gap-10">
            <Donut p={donut} />
            <div className="m-col m-gap-7 m-grow">
              {(
                [
                  ['Critical', 5, COLORS.critical],
                  ['Warning', 15, COLORS.warning],
                  ['Info', 10, COLORS.info],
                ] as const
              ).map(([label, count, color]) => (
                <div key={label} className="m-row m-gap-5">
                  <Dot color={color} />
                  <span className="m-t-body m-c-secondary m-grow">{label}</span>
                  <span className="m-t-body">{figure(count, donut)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="m-card m-panel m-grow" style={reveal(t, 1.0)}>
          <PanelHeader title="Problems by check" />
          <div className="m-col m-gap-7">
            {CHECKS.map(([label, count, bars], index) => {
              const grow = progress(t, 1.2 + index * 0.12, 0.8);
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

        <div className="m-card m-panel" style={{ width: 194.36, flex: 'none', ...reveal(t, 1.1) }}>
          <PanelHeader title="Checks">
            <span className="m-row">
              <Tab active>Schedule</Tab>
              <Tab>Status</Tab>
            </span>
          </PanelHeader>
          <div className="m-col">
            {SCHEDULE.map(([label, runs, next], row) => {
              const hourly = row === 0;
              const done = hourly && ran ? runs + 1 : runs;
              return (
                <div key={label} className={`m-schedule${row < SCHEDULE.length - 1 ? ' m-schedule--ruled' : ''}`}>
                  <span className="m-t-body" style={{ width: 34.44 }}>
                    {label}
                  </span>
                  <span className="m-row m-gap-4 m-grow">
                    {Array.from({ length: done }, (_, run) => (
                      <span
                        key={run}
                        className="m-run"
                        style={{
                          opacity: run === runs ? progress(t, NEW_RUN, 0.4) : progress(t, 1.5 + row * 0.2 + run * 0.07, 0.25),
                        }}
                      >
                        <Dot color={COLORS.ok} />
                      </span>
                    ))}
                    <span className="m-tick" />
                    <Dot color="#6b6b6b" />
                  </span>
                  <span className="m-t-tiny m-c-muted">{hourly && ran ? 'next 11:15' : next}</span>
                  <span className={hourly && t >= NEW_RUN - 0.6 && t < NEW_RUN ? 'm-running' : undefined}>
                    <IconButton framed>
                      <Play size={7.38} />
                    </IconButton>
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="m-col m-gap-7">
        <div className="m-tabs" style={reveal(t, 2.5)}>
          <Tab active>Feed</Tab>
          <Tab>Keywords</Tab>
          <Tab>Signals</Tab>
          <Tab>Changes</Tab>
          <Tab>Runs</Tab>
        </div>
        <div className="m-row m-gap-5" style={reveal(t, 2.65)}>
          <Chip className="m-select">
            All campaigns <CaretDown size={ICON} />
          </Chip>
          <Chip className="m-select">
            Last 30 days <CaretDown size={ICON} />
          </Chip>
          <span className="m-spacer" />
          <Chip className="m-select">
            Alerts and reports <CaretDown size={ICON} />
          </Chip>
          <Chip className="m-select">
            Any importance <CaretDown size={ICON} />
          </Chip>
          <Chip icon={<Eraser size={ICON} />}>Show cleared</Chip>
          <Chip icon={<Eraser size={ICON} />}>Clear all (10)</Chip>
        </div>

        <div className="m-card" style={reveal(t, 3.0, 0.6, 10)}>
          <div className="m-report__head">
            <span className="m-row m-gap-5">
              <PlatformLogo platform="meta" />
              <span className="m-t-body">Meta</span>
            </span>
            <span className="m-t-label">Daily report</span>
            <span className="m-t-body m-c-muted">Wed 9 Dec · figures 30 Nov to 6 Dec</span>
            <span className="m-spacer" />
            <CaretUp size={ICON} />
          </div>
          <div className="m-report__metrics">
            {(
              [
                ['Spend', 3000, { prefix: '€' }],
                ['Leads', 600, {}],
                ['CPC', 0.25, { prefix: '€', decimals: 2 }],
                ['Cost per lead', 5, { prefix: '€', decimals: 2 }],
              ] as const
            ).map(([label, value, format]) => (
              <div key={label} className="m-report__metric">
                <span className="m-t-muted">{label}</span>
                <span className="m-t-value">{figure(value, reportCount, format)}</span>
              </div>
            ))}
          </div>
          <div className="m-report__body">
            <div className="m-col m-gap-7 m-grow">
              <span className="m-t-label">Madison&apos;s read</span>
              {/* The whole sentence holds its place, so the card does not grow as it is written. */}
              <span className="m-t-value m-typed">
                <span className="m-typed__ghost">{READ}</span>
                <span className="m-typed__text">{typed(READ, t, 3.5, 120)}</span>
              </span>
              <span className="m-t-label" style={{ marginTop: 2.46, ...reveal(t, 4.4) }}>
                Worth noticing
              </span>
              <ul className="m-bullets">
                {BULLETS.map((bullet, index) => (
                  <li key={bullet} style={reveal(t, 4.6 + index * 0.3)}>
                    {bullet}
                  </li>
                ))}
              </ul>
            </div>
            <div className="m-feedback" style={reveal(t, 5.6)}>
              <div className="m-row m-between">
                <span className="m-t-label">Was this useful?</span>
                <span className="m-t-body m-c-muted">Add a reason</span>
              </div>
              <div className="m-row m-gap-5">
                <Chip icon={<ThumbsUp size={ICON} />} className="m-vote">
                  Useful
                </Chip>
                <Chip icon={<ThumbsDown size={ICON} />} className="m-vote">
                  Not useful
                </Chip>
              </div>
              <span className="m-divider" />
              <div className="m-row m-between">
                <Chip icon={<ChatCircle size={ICON} />} className="m-ghost">
                  Ask Madison
                </Chip>
                <Chip icon={<Eraser size={ICON} />} className="m-ghost">
                  Clear
                </Chip>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});
