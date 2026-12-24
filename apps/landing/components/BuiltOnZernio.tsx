import type { CSSProperties } from 'react';

import { PixelIcon } from '@/components/PixelIcon';
import { COLORS, PlatformLogo } from '@/components/mocks/parts';

const PARTS = [
  {
    title: 'Connected accounts',
    text: 'Google Ads and Meta Ads, connected from Madison. One Zernio login reads them all.',
  },
  {
    title: 'Rules',
    text: 'Conditions on campaigns, ad sets, ads, keywords and search terms. Zernio checks them on a schedule and raises the alerts.',
  },
  {
    title: 'Staged changes',
    text: 'Madison stages each ad change, and a person confirms it. The one exception: a rule that you turn on to change ads without asking.',
  },
];

/** The cost per click of the campaign, day by day. The last day goes over the limit of the rule. */
const CPC = [1.9, 2.1, 2.0, 2.3, 2.2, 2.4, 2.2, 2.1, 2.3, 2.4, 2.3, 2.84];
const LIMIT = 2.5;
const LAST = 2.84;
/** The chart, in px: a day is 48 wide. The last day is level with the €2.84 of the panel beside it. */
const CHART = { width: 690, height: 360, left: 60, bottom: 320, day: 48, euro: 146.7 };
const chartY = (value: number) => CHART.bottom - (value - 1) * CHART.euro;
const END = CHART.left + CPC.length * CHART.day;

/** The cost as steps, one flat piece a day. */
const STEPS = CPC.map(
  (value, day) => `${day === 0 ? 'M' : 'L'}${CHART.left + day * CHART.day} ${chartY(value)}H${CHART.left + (day + 1) * CHART.day}`,
).join('');

function CpcChart() {
  return (
    <div className="w-chart" style={{ '--limit': `${(chartY(LIMIT) / CHART.height) * 100}%` } as CSSProperties}>
      <svg viewBox={`0 0 ${CHART.width} ${CHART.height}`}>
        <defs>
          <pattern id="w-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <path d="M0 0V6" className="w-chart__hatch" />
          </pattern>
        </defs>
        {[1, 1.5, 2, LIMIT, 3].map((value) => (
          <g key={value} data-limit={value === LIMIT ? '' : undefined}>
            <path d={`M${CHART.left} ${chartY(value)}H${CHART.width}`} className="w-chart__grid" />
            <text x={CHART.left - 12} y={chartY(value) + 4} textAnchor="end">
              €{value.toFixed(2)}
            </text>
          </g>
        ))}
        <path d={`${STEPS}V${chartY(1)}H${CHART.left}Z`} fill="url(#w-hatch)" />
        <rect x={END - CHART.day} y={chartY(LAST)} width={CHART.day} height={chartY(LIMIT) - chartY(LAST)} className="w-chart__over" />
        <path d={STEPS} className="w-chart__line" />
        <path d={`M${END} ${chartY(LAST)}H${CHART.width}`} className="w-chart__link" />
        <rect x={END - 4} y={chartY(LAST) - 4} width="8" height="8" className="w-chart__mark" />
        {CPC.map((_, day) => (
          <text key={day} x={CHART.left + (day + 0.5) * CHART.day} y={344} textAnchor="middle">
            {day + 1}
          </text>
        ))}
      </svg>
      <div className="w-rule">
        <span className="w-rule__name">
          <span className="w-rule__icon">
            <PixelIcon name="bulletlist" size={14} />
          </span>
          Rule
        </span>
        CPC above €2.50
      </div>
    </div>
  );
}

/** The change that the rule leads to: the reason, the diff and the two answers of a person. */
function StagedChange() {
  return (
    <div className="w-change">
      <div className="w-change__block">
        <span className="w-label">Brand search · cost per click</span>
        <span className="w-change__value">€2.84</span>
        <span className="w-change__meter">
          <span style={{ flex: 250, background: COLORS.info }} />
          <span style={{ flex: 34, background: COLORS.warning }} />
        </span>
        <span className="w-change__legend">
          <span style={{ '--dot': COLORS.info } as CSSProperties}>
            Limit <b>€2.50</b>
          </span>
          <span style={{ '--dot': COLORS.warning } as CSSProperties}>
            Over <b>€0.34</b>
          </span>
        </span>
      </div>
      <div className="w-change__block">
        <span className="w-label">Staged change</span>
        <span className="w-change__value">Pause Brand search</span>
      </div>
      <div className="w-change__diff">
        <div>
          <span>-</span>&quot;status&quot;: &quot;active&quot;
        </div>
        <div>
          <span>+</span>&quot;status&quot;: &quot;paused&quot;
        </div>
      </div>
      <p className="w-change__note">Google Ads gets nothing until a person says yes.</p>
      <div className="w-change__actions">
        <span>Discard 1</span>
        <span>Confirm 1 change</span>
      </div>
    </div>
  );
}

/** "Built on Zernio": one picture of an account, a rule and the change that it leads to, with the words of each below. */
export function BuiltOnZernio() {
  return (
    <section id="built-on-zernio" className="built container framed" aria-labelledby="built-on-zernio-title">
      <div className="section-header">
        <p className="tag">Built on Zernio</p>
        <h2 id="built-on-zernio-title" className="section-header__title">
          Built on Zernio&apos;s accounts and rules
        </h2>
        <p className="section-header__lead">
          Madison runs on two parts of Zernio: the ad accounts you connect, and the rules that check them on a schedule. The same API is
          yours to build your own agent.
        </p>
      </div>

      <div className="built__stage dark" aria-hidden="true">
        <div className="w-panel">
          <div className="w-accounts">
            <span className="w-accounts__tab" data-open="">
              <PlatformLogo platform="google" size={18} />
              Acme Co · Search
              <span className="w-accounts__id">123-456-7890</span>
            </span>
            <span className="w-accounts__tab">
              <PlatformLogo platform="meta" size={18} />
              Acme Co · EU
            </span>
            <span className="w-accounts__range">Last 12 days</span>
          </div>
          <div className="w-panel__body">
            <CpcChart />
            <StagedChange />
          </div>
        </div>
      </div>

      <ul className="built__parts">
        {PARTS.map((part) => (
          <li key={part.title}>
            <h3 className="built__title">{part.title}</h3>
            <p className="built__text">{part.text}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
