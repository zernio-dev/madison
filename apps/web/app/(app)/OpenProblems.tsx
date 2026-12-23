'use client';

import { Cell, Pie, PieChart, ResponsiveContainer } from 'recharts';
import type { LiveCount } from '@madison/core/madison';
import { CHART_COLORS } from '@/components/admin-ui/chart-style';
import { severityTiers, type Severity } from './severities';

/**
 * How serious the open problems are: a ring coloured by severity around the number that matters most, the critical ones (with none, the
 * next severity). Pointing at a part shows its number instead, and a click lists its problems, as a click on the number does.
 * `SeverityLegend` has a button for each; the headline says the total.
 */
export function OpenProblems({
  live,
  picked,
  active,
  onActive,
  onSeverity,
}: {
  live: LiveCount[];
  /** The severity whose problems are listed: it stays in the middle. */
  picked: Severity | null;
  /** The severity under the pointer or the focus: the others fade. */
  active: Severity | null;
  onActive: (severity: Severity | null) => void;
  onSeverity: (severity: Severity) => void;
}) {
  const tiers = severityTiers(live);
  const shown = tiers.find(({ key }) => key === active) ?? tiers.find(({ key }) => key === picked);
  const middle = shown ?? tiers[0];
  const words = (
    <>
      <span>{middle?.key === 'critical' ? 'Fix now' : 'Open'}</span>{' '}
      <span className="text-4xl font-medium leading-tight tracking-tight tabular-nums text-foreground">{middle?.value ?? 0}</span>{' '}
      <span>{middle?.label ?? 'problems'}</span>
    </>
  );
  const wordsClass = 'pointer-events-auto flex flex-col items-center px-5 py-2 text-sm text-muted-foreground';
  return (
    <div className="relative size-full" onMouseLeave={() => onActive(null)}>
      <div className="size-full" aria-hidden>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart accessibilityLayer={false} margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
            <Pie
              data={tiers.length > 0 ? tiers : [{ value: 1 }]}
              dataKey="value"
              startAngle={90}
              endAngle={-270}
              innerRadius="93%"
              outerRadius="100%"
              paddingAngle={tiers.length > 1 ? 2 : 0}
              minAngle={12}
              stroke="none"
              rootTabIndex={-1}
              animationDuration={700}
            >
              {tiers.length > 0 ? (
                tiers.map(({ key, color }) => (
                  <Cell
                    key={key}
                    fill={color}
                    fillOpacity={shown && key !== shown.key ? 0.25 : 1}
                    className="cursor-pointer outline-hidden transition-[fill-opacity] duration-200"
                    onMouseEnter={() => onActive(key)}
                    onClick={() => onSeverity(key)}
                  />
                ))
              ) : (
                <Cell fill={CHART_COLORS.neutral} fillOpacity={0.25} />
              )}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
      </div>
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        {middle ? (
          <button
            type="button"
            data-testid="ring-middle"
            aria-pressed={picked === middle.key}
            onClick={() => onSeverity(middle.key)}
            className={`${wordsClass} hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring`}
          >
            {words}
          </button>
        ) : (
          <p data-testid="ring-middle" className={wordsClass}>
            {words}
          </p>
        )}
      </div>
    </div>
  );
}
