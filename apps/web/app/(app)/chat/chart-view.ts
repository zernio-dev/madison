/** How a valid chart spec reads as text: axis and value formats, sorted rows, and the table and CSV behind the chart. */
import { BYTE_ORDER_MARK, stringifyCsvRecords } from '@madison/core/csv';

import type { ChartFormat, ChartSpec } from './chart-spec';

export type Axis = 'left' | 'right';
type Series = ChartSpec['series'][number];
type Row = ChartSpec['data'][number];
export type Cell = Row[string] | undefined;

function numberFormat({
  format,
  currency,
  compact,
}: {
  format: ChartFormat;
  currency: string;
  compact: boolean;
}): (value: number) => string {
  const notation = compact ? 'compact' : 'standard';
  if (format === 'currency') {
    const money = new Intl.NumberFormat('en-US', { style: 'currency', currency, notation, maximumFractionDigits: 2 });
    return (value) => money.format(value);
  }
  const plain = new Intl.NumberFormat('en-US', { notation, maximumFractionDigits: compact ? 1 : 2 });
  return format === 'percent' ? (value) => `${plain.format(value)}%` : (value) => plain.format(value);
}

const dates = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options });
const DAY = dates({ month: 'short', day: 'numeric' });
const MONTH = dates({ month: 'short', year: 'numeric' });
const FULL = dates({ month: 'short', day: 'numeric', year: 'numeric' });
const SPAN_IN_MONTHS_MS = 120 * 86_400_000;

export const axisOf = (series: Series): Axis => series.axis ?? 'left';
const cellText = (value: Cell) => (value === null || value === undefined ? '' : String(value));

/** Everything the chart, its table and its CSV read off a valid spec. */
export function viewOf(spec: ChartSpec) {
  const currency = (spec.currency ?? 'USD').toUpperCase();
  const time = spec.x.type === 'time';
  const rows = time ? [...spec.data].sort((a, b) => Date.parse(cellText(a[spec.x.key])) - Date.parse(cellText(b[spec.x.key]))) : spec.data;
  const xs = rows.map((row) => row[spec.x.key]).filter((value) => value !== null && value !== undefined);
  const span = time && xs.length ? Date.parse(String(xs.at(-1))) - Date.parse(String(xs[0])) : 0;
  const axes = (['left', 'right'] as const).filter((axis) => spec.series.some((series) => axisOf(series) === axis));
  const formatOf = (series: Series) => series.format ?? 'number';
  const axisFormat = (axis: Axis) =>
    numberFormat({ format: formatOf(spec.series.find((series) => axisOf(series) === axis)!), currency, compact: true });
  const valueText = (series: Series, value: Cell) =>
    typeof value === 'number' ? numberFormat({ format: formatOf(series), currency, compact: false })(value) : '';
  const xText = (value: Cell) => (time && value ? FULL.format(new Date(String(value))) : cellText(value));
  const xTick = (value: Cell) =>
    time && value ? (span > SPAN_IN_MONTHS_MS ? MONTH : DAY).format(new Date(String(value))) : cellText(value);
  const xName = spec.x.label ?? spec.x.key;
  const range = xs.length > 1 ? `${xText(xs[0])} to ${xText(xs.at(-1))}` : xText(xs[0]);
  return {
    spec,
    rows,
    axes,
    axisFormat,
    valueText,
    xText,
    xTick,
    xName,
    summary: `${spec.title}. ${spec.type.charAt(0).toUpperCase()}${spec.type.slice(1)} chart of ${spec.series.map((series) => series.label).join(', ')} by ${xName}, ${range}.`,
  };
}
export type View = ReturnType<typeof viewOf>;

const PLOT_HEIGHT = 260;
/** A page of the PDF of a report holds a chart of this height. A higher one would be cut. */
const MAX_PLOT_HEIGHT = 800;
/** Room for the name of a horizontal bar. Recharts leaves out the names that do not fit. */
const BAR_ROW_HEIGHT = 26;
/** The value axis and the margin. */
const PLOT_EDGES = 38;

export const isHorizontal = ({ type, orientation }: ChartSpec) => type === 'bar' && orientation === 'horizontal';

/** A chart of horizontal bars grows with its rows, so that each bar keeps its name. */
export const plotHeightOf = ({ spec, rows }: View) =>
  isHorizontal(spec) ? Math.min(MAX_PLOT_HEIGHT, Math.max(PLOT_HEIGHT, rows.length * BAR_ROW_HEIGHT + PLOT_EDGES)) : PLOT_HEIGHT;

export const tableOf = ({ spec, rows, xText, xName, valueText }: View) =>
  rows.map((row) =>
    Object.fromEntries([
      [xName, xText(row[spec.x.key])],
      ...spec.series.map((series) => [series.label, valueText(series, row[series.key])]),
    ]),
  );

export function csvOf({ spec, rows, xName }: View): string {
  const cell = (value: Cell) => (typeof value === 'number' ? value : cellText(value));
  const records = [
    [xName, ...spec.series.map((series) => series.label)],
    ...rows.map((row) => [cell(row[spec.x.key]), ...spec.series.map((series) => cell(row[series.key]))]),
  ];
  return BYTE_ORDER_MARK + stringifyCsvRecords(records, { guardFormulas: true });
}
