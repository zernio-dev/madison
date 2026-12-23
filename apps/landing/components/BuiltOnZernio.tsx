'use client';

import type { ReactNode } from 'react';

import { PixelIcon, type PixelIconName } from '@/components/PixelIcon';
import { COLORS, PlatformLogo, figure, progress, reveal } from '@/components/mocks/parts';
import { useSlides } from '@/components/useSlides';

/** How long each step plays, in seconds; then the next one opens. */
const STEP_SECONDS = 7;

type Step = {
  id: string;
  icon: PixelIconName;
  title: string;
  text: string;
  /**
   * The calls of the step, one line each. `//` lines are comments; elsewhere a quoted value (not a key) and the path
   * after an HTTP method are drawn lighter. The calls are Zernio's own (docs/internals/building-on-zernio.md).
   */
  code: string[];
  /** What the step looks like in Madison, at `t` seconds of its play. */
  visual: (t: number) => ReactNode;
};

const STEPS: Step[] = [
  {
    id: 'accounts',
    icon: 'users',
    title: 'Connected accounts',
    text: 'Google Ads and Meta Ads, connected from Madison. One Zernio login reads them all.',
    code: [
      '// The ad accounts you connected',
      'GET /v2/ad-accounts',
      '',
      '// Their campaigns, with spend and results',
      'GET /v2/ad-accounts/{adAccountId}/campaigns',
    ],
    visual: (t) => <AccountsVisual t={t} />,
  },
  {
    id: 'rules',
    icon: 'bulletlist',
    title: 'Rules',
    text: 'Conditions on campaigns, ad sets, ads, keywords and search terms. Zernio checks them on a schedule and raises the alerts.',
    code: [
      'POST /v1/ads/rules',
      '{',
      '  "adAccountId": "act_xxx",',
      '  "level": "campaign",',
      '  "conditions": { "all": [',
      '    { "metric": "cpc", "op": ">", "value": 2.5,',
      '      "window": "yesterday" }',
      '  ]},',
      '  "actions": [{ "type": "notify" }],',
      '  "schedule": { "everyMinutes": 1440 }',
      '}',
    ],
    visual: (t) => <RulesVisual t={t} />,
  },
  {
    id: 'changes',
    icon: 'text-align-justify-box',
    title: 'Staged changes',
    text: 'Madison stages each ad change, and a person confirms it. The one exception: a rule that you turn on to change ads without asking.',
    code: [
      '// Stage it: the ad network gets nothing yet',
      'PATCH /v2/campaigns/{id}?stage=true',
      '{ "status": "paused" }',
      '',
      '// A person confirms it, and Zernio sends it',
      'POST /v2/ads/changes/{changeId}/confirm',
    ],
    visual: (t) => <ChangeVisual t={t} />,
  },
];

const DURATIONS = STEPS.map(() => STEP_SECONDS);

function CodeLine({ line }: { line: string }) {
  if (line.startsWith('//')) return <span className="code__comment">{line}</span>;
  const method = /^(GET|POST|PATCH) /.exec(line);
  if (method) {
    return (
      <>
        {method[0]}
        <span className="code__value">{line.slice(method[0].length)}</span>
      </>
    );
  }
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of line.matchAll(/"[^"]*"/g)) {
    const end = match.index + match[0].length;
    // A key is followed by a colon; only values are drawn lighter.
    if (line.slice(end).trimStart().startsWith(':')) continue;
    parts.push(line.slice(last, match.index));
    parts.push(
      <span key={match.index} className="code__value">
        {match[0]}
      </span>,
    );
    last = end;
  }
  parts.push(line.slice(last));
  return <>{parts}</>;
}

/** A part of a card that opens when its time comes: the card grows around it, so it stays in the middle of the panel. */
function Grow({ t, at, children }: { t: number; at: number; children: ReactNode }) {
  return (
    <div className="zv-grow" data-open={t >= at ? '' : undefined}>
      <div style={reveal(t, at + 0.1, 0.4)}>{children}</div>
    </div>
  );
}

/** Seven days of spend of an account, as bars that grow from the left. */
function Spark({ t, at, values }: { t: number; at: number; values: number[] }) {
  const top = Math.max(...values);
  return (
    <span className="zv-spark">
      {values.map((value, index) => (
        <span key={index} style={{ height: `${(value / top) * 100 * progress(t, at + index * 0.06, 0.5)}%` }} />
      ))}
    </span>
  );
}

const ACCOUNTS = [
  { platform: 'google' as const, name: 'Acme Co · Search', id: '123-456-7890', spend: 8000, days: [6, 7, 6.5, 8, 7.5, 9, 8.6] },
  { platform: 'meta' as const, name: 'Acme Co · EU', id: 'act_xxx', spend: 3000, days: [3, 3.4, 2.8, 3.6, 3.2, 3.9, 4.1] },
];

/** Step 1: the two connected ad accounts, and what they spent. */
function AccountsVisual({ t }: { t: number }) {
  return (
    <div className="zv-card" style={reveal(t, 0.1)}>
      <div className="zv-card__head">
        <span>Ad accounts</span>
        <span className="zv-muted">Last 7 days</span>
      </div>
      {ACCOUNTS.map((account, index) => {
        const at = 0.6 + index * 0.5;
        return (
          <Grow key={account.id} t={t} at={at}>
            <div className="zv-row">
              <span className="zv-tile">
                <PlatformLogo platform={account.platform} />
              </span>
              <span className="zv-row__name">
                {account.name}
                <span className="zv-muted zv-mono">{account.id}</span>
              </span>
              <Spark t={t} at={at + 0.4} values={account.days} />
              <span className="zv-row__value">{figure(account.spend, progress(t, at + 0.4, 1.4), { prefix: '€' })}</span>
            </div>
          </Grow>
        );
      })}
    </div>
  );
}

/** The cost per click of Brand search, day by day, against the €2.50 limit of the rule. */
const DAYS = [1.9, 2.1, 2.0, 2.3, 2.2, 2.4, 2.2, 2.84];
const LIMIT = 2.5;
const CHART_TOP = 3;

/** Step 2: the rule of the code, checked every day, and the alert it raised. */
function RulesVisual({ t }: { t: number }) {
  return (
    <div className="zv-card" style={reveal(t, 0.1)}>
      <div className="zv-card__head">
        <span className="zv-title">
          <span className="zv-tile">
            <PixelIcon name="bell" size={16} />
          </span>
          CPC above €2.50
        </span>
        <span className="zv-chip">Every day</span>
      </div>
      <Grow t={t} at={0.6}>
        <div className="zv-chart">
          <span className="zv-chart__limit" style={{ bottom: `${(LIMIT / CHART_TOP) * 100}%`, opacity: progress(t, 1.6, 0.4) }}>
            <span>€2.50</span>
          </span>
          {DAYS.map((value, index) => (
            <span
              key={index}
              className="zv-chart__bar"
              style={{
                height: `${(value / CHART_TOP) * 100 * progress(t, 0.8 + index * 0.12, 0.5)}%`,
                background: value > LIMIT ? COLORS.warning : '#3a3a3c',
              }}
            />
          ))}
        </div>
      </Grow>
      <Grow t={t} at={2.6}>
        <div className="zv-row">
          <PixelIcon name="warning-diamond" size={16} color={COLORS.warning} />
          <span className="zv-row__name">Brand search</span>
          <span className="zv-row__value zv-row__value--inline">
            €2.84
            <span className="zv-muted zv-mono">Yesterday</span>
          </span>
        </div>
      </Grow>
    </div>
  );
}

/** When the person presses Approve on the staged change, and when Zernio has sent it, in seconds. */
const PRESS_AT = 3.6;
const SENT_AT = 4.1;

/** Step 3: a staged pause waits for a yes, then goes to the ad network. */
function ChangeVisual({ t }: { t: number }) {
  const sent = t >= SENT_AT;
  return (
    <div className="zv-card" style={reveal(t, 0.1)}>
      <div className="zv-card__head">
        <span className="zv-title">
          <span className="zv-tile">
            <PixelIcon name="pause" size={16} />
          </span>
          <span className="zv-row__name">
            Pause Brand search
            <span className="zv-muted zv-small">Spent 2.1× its usual today</span>
          </span>
        </span>
      </div>
      <Grow t={t} at={0.6}>
        <div className="zv-row">
          <span className="zv-status">
            <span className="zv-dot" style={{ background: COLORS.ok }} />
            Active
          </span>
          <span className="zv-muted">→</span>
          <span className="zv-status">
            <span className="zv-dot" style={{ background: '#a3a3a3' }} />
            Paused
          </span>
        </div>
      </Grow>
      <Grow t={t} at={1.2}>
        <div className="zv-actions">
          {sent ? (
            <span className="zv-sent">
              <PixelIcon name="checkbox-on" size={16} color={COLORS.ok} />
              Sent to Google Ads
            </span>
          ) : (
            <>
              <span className="zv-approve" data-pressed={t >= PRESS_AT ? '' : undefined}>
                Approve
              </span>
              <span className="zv-decline">Discard</span>
              <span className="zv-muted zv-small zv-push">Waiting for your yes</span>
            </>
          )}
        </div>
      </Grow>
    </div>
  );
}

/**
 * "Built on Zernio": three steps (connected accounts, rules, staged changes) that play one after the other (useSlides).
 * Each shows Zernio's calls on the left and what they look like in Madison on the right; the line above the open step
 * fills while it plays.
 */
export function BuiltOnZernio() {
  const { ref, active, open, time, played, hold } = useSlides<HTMLElement>(DURATIONS);
  const step = STEPS[active] ?? STEPS[0];
  if (!step) return null;
  const t = time(active);

  return (
    <section ref={ref} id="built-on-zernio" className="built container framed" aria-labelledby="built-on-zernio-title" {...hold}>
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

      <div className="built__body">
        <div className="built__showcase dark" id="built-panel" role="tabpanel" aria-labelledby={`built-tab-${step.id}`}>
          <div className="window">
            <div className="window__bar">
              <span className="window__dots" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              <img src="/landing/madison-wordmark-muted.svg" alt="Madison" width={87} height={9.8} />
            </div>
            <div className="window__body">
              <pre key={step.id} className="code" tabIndex={0} aria-label={`Zernio API calls: ${step.title}`}>
                <code>
                  {step.code.map((line, index) => (
                    <span key={index} className="code__line" style={reveal(t, 0.1 + index * 0.08, 0.4)}>
                      <CodeLine line={line} />
                    </span>
                  ))}
                </code>
              </pre>
              <div className="window__visual" aria-hidden="true">
                {step.visual(t)}
              </div>
            </div>
          </div>
        </div>

        <div className="built__steps" role="tablist" aria-label="Built on Zernio">
          {STEPS.map((item, index) => {
            const selected = index === active;
            return (
              <button
                key={item.id}
                id={`built-tab-${item.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls="built-panel"
                tabIndex={selected ? 0 : -1}
                className="built__step"
                onClick={() => open(index)}
                onKeyDown={(event) => {
                  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
                  const next = (index + (event.key === 'ArrowRight' ? 1 : STEPS.length - 1)) % STEPS.length;
                  open(next);
                  document.getElementById(`built-tab-${STEPS[next]?.id}`)?.focus();
                }}
              >
                {/* The line fills while the step plays; with reduced motion it is full at once. */}
                <span className="built__line" aria-hidden="true">
                  <span style={{ transform: `scaleX(${selected ? (t === Infinity ? 1 : played) : 0})` }} />
                </span>
                <span className="icon-tile" aria-hidden="true">
                  <PixelIcon name={item.icon} />
                </span>
                <span className="block__text">
                  <span className="block__title">{item.title}</span>
                  <span className="block__lead">{item.text}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
