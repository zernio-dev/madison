'use client';

import { useMemo } from 'react';
import type { CheckKey, CheckStatus, LiveCount } from '@madison/core/madison';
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

const ROW = 'col-span-3 grid h-9 grid-cols-subgrid items-center px-4 sm:h-8';

/**
 * Which checks the open problems of the list come from, under its filters; a click on a check lists its problems. HTML rows, not a
 * chart axis: a check's name stays on one line at any width, with its total beside its bar. With no problem the list says so.
 */
export function ProblemsByCheck({
  live,
  checks,
  onCheck,
}: {
  live: LiveCount[];
  checks: CheckStatus[];
  onCheck: (checkKey: CheckKey) => void;
}) {
  const rows = useMemo(() => checkRows({ live, checks }), [live, checks]);
  if (rows.length === 0) return null;
  const biggest = Math.max(...rows.map(totalOf));
  return (
    <Widget title="Problems by check" className="h-auto" bodyClassName="px-0 pb-2">
      <ul className="grid grid-cols-[fit-content(50%)_minmax(0,1fr)_auto] text-sm">
        {rows.map((row) => {
          const { checkKey, label } = row;
          const total = totalOf(row);
          const content = (
            <>
              <span className="truncate pr-4 text-left text-muted-foreground">{label}</span>
              <span className="flex h-2" aria-hidden>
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
              <span className="pl-4 text-right font-medium tabular-nums text-foreground">{total}</span>
            </>
          );
          return (
            <li key={checkKey} className="col-span-3 grid grid-cols-subgrid">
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
                  className={`${ROW} hover:bg-accent/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`}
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
