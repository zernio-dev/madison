'use client';

import { useMemo } from 'react';
import type { CheckKey, CheckStatus, LiveCount } from '@madison/core/madison';
import { cn } from '@/libs/utils/cn';
import { SEVERITIES } from './severities';
import { Widget } from './Widget';

/** The biggest checks get a row each, the rest share one, so the list below stays in view. */
const CHECK_BARS = 5;
const OTHER = 'other';

interface CheckRow {
  checkKey: CheckKey | typeof OTHER;
  label: string;
  critical: number;
  warn: number;
  info: number;
}

const totalOf = (row: CheckRow) => row.critical + row.warn + row.info;

/** One row per check, biggest first; past the first few, the rest are summed into one row. */
export function checkRows({ live, checks }: { live: LiveCount[]; checks: CheckStatus[] }): CheckRow[] {
  const labels = new Map(checks.map((check) => [check.key, check.label]));
  const byCheck = new Map<CheckKey, CheckRow>();
  for (const count of live) {
    const row = byCheck.get(count.checkKey) ?? {
      checkKey: count.checkKey,
      label: labels.get(count.checkKey) ?? count.checkKey,
      critical: 0,
      warn: 0,
      info: 0,
    };
    row[count.severity] += count.count;
    byCheck.set(count.checkKey, row);
  }
  const sorted = [...byCheck.values()].sort((a, b) => totalOf(b) - totalOf(a));
  if (sorted.length <= CHECK_BARS + 1) return sorted;
  const rest = sorted.slice(CHECK_BARS);
  const other: CheckRow = { checkKey: OTHER, label: `${rest.length} other checks`, critical: 0, warn: 0, info: 0 };
  for (const row of rest) for (const severity of SEVERITIES) other[severity.key] += row[severity.key];
  return [...sorted.slice(0, CHECK_BARS), other];
}

const severityCounts = (row: CheckRow) =>
  SEVERITIES.filter((severity) => row[severity.key] > 0)
    .map((severity) => `${row[severity.key]} ${severity.label.toLowerCase()}`)
    .join(', ');

/** One line where the card is wide; in a column, the bar goes under the name and the total. */
const ROW =
  'grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-4 py-2 text-left @xs:grid-cols-[8.5rem_minmax(0,1fr)_auto] @xs:py-1.5 @xl:grid-cols-[12rem_minmax(0,1fr)_auto]';

/** Which checks the open problems come from, coloured by severity; a click on a check lists its problems. With no problem it is not there. */
export function ProblemsByCheck({
  live,
  checks,
  onCheck,
  className,
}: {
  live: LiveCount[];
  checks: CheckStatus[];
  onCheck: (checkKey: CheckKey) => void;
  className?: string;
}) {
  const rows = useMemo(() => checkRows({ live, checks }), [live, checks]);
  if (rows.length === 0) return null;
  const biggest = Math.max(...rows.map(totalOf));
  return (
    <Widget title="Problems by check" className={cn('h-auto', className)} bodyClassName="px-0 pb-2">
      <ul className="@container text-sm">
        {rows.map((row) => {
          const { checkKey, label } = row;
          const total = totalOf(row);
          const content = (
            <>
              <span className="truncate text-foreground">{label}</span>
              <span className="col-span-2 row-start-2 h-2 bg-muted @xs:col-span-1 @xs:row-start-auto" aria-hidden>
                <span className="flex h-full" style={{ width: `${(total / biggest) * 100}%` }}>
                  {SEVERITIES.map((severity) =>
                    row[severity.key] > 0 ? (
                      <span
                        key={severity.key}
                        className="h-full"
                        style={{ flexGrow: row[severity.key], backgroundColor: severity.color }}
                      />
                    ) : null,
                  )}
                </span>
              </span>
              <span className="text-right font-medium tabular-nums text-foreground">{total}</span>
            </>
          );
          return (
            <li key={checkKey}>
              {checkKey === OTHER ? (
                <div className={ROW} title={severityCounts(row)}>
                  {content}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => onCheck(checkKey)}
                  title={severityCounts(row)}
                  aria-label={`List the ${label} problems (${severityCounts(row)})`}
                  className={`${ROW} transition-colors hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`}
                >
                  {content}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </Widget>
  );
}
