'use client';

import { Cell, Pie, PieChart, ResponsiveContainer } from 'recharts';
import type { LiveCount } from '@madison/core/madison';
import { CHART_COLORS } from '@/components/admin-ui/chart-style';
import { SEVERITIES, sumCounts, type Severity } from './severities';

/**
 * How serious the open problems are: a ring coloured by severity around one line for each ("2 critical"). Both list the problems of a
 * severity. The lines are the buttons for a finger, a keyboard and a screen reader, which skips the ring. The headline says the total.
 */
export function OpenProblems({
  live,
  active,
  onActive,
  onSeverity,
}: {
  live: LiveCount[];
  /** The severity under the pointer or the focus: the others fade. */
  active: Severity | null;
  onActive: (severity: Severity | null) => void;
  onSeverity: (severity: Severity) => void;
}) {
  const tiers = SEVERITIES.map(({ key, label, color }) => ({
    key,
    label: label.toLowerCase(),
    color,
    value: sumCounts(live.filter((row) => row.severity === key)),
  })).filter(({ value }) => value > 0);
  const pointed = tiers.some(({ key }) => key === active);
  // A tap leaves the pointer behind on a phone, so the ring is whole again once its problems are listed.
  const list = (severity: Severity) => {
    onActive(null);
    onSeverity(severity);
  };
  return (
    <div className="relative size-full" onMouseLeave={() => onActive(null)}>
      <div className="size-full" aria-hidden>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart accessibilityLayer={false}>
            <Pie
              data={tiers.length > 0 ? tiers : [{ value: 1 }]}
              dataKey="value"
              startAngle={90}
              endAngle={-270}
              innerRadius="84%"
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
                    fillOpacity={pointed && key !== active ? 0.25 : 1}
                    className="cursor-pointer outline-hidden transition-[fill-opacity] duration-200"
                    onMouseEnter={() => onActive(key)}
                    onClick={() => list(key)}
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
        {tiers.length > 0 ? (
          <ul aria-label="Open problems by severity">
            {tiers.map(({ key, label, color, value }) => (
              <li key={key}>
                <button
                  type="button"
                  onClick={() => list(key)}
                  onMouseEnter={() => onActive(key)}
                  onMouseLeave={() => onActive(null)}
                  onFocus={() => onActive(key)}
                  onBlur={() => onActive(null)}
                  aria-label={`List the ${label} problems (${value})`}
                  className="pointer-events-auto flex h-6 w-full items-center gap-1 px-1.5 text-[13px] whitespace-nowrap text-foreground hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden />
                  <span>
                    <span className="font-medium tabular-nums">{value}</span> {label}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
