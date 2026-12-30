'use client';

import { useMemo, useState, type ReactNode } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Text,
  Tooltip,
  useChartWidth,
  XAxis,
  YAxis,
} from 'recharts';
import type { LucideIcon } from '@/components/ui/icons';
import { TriangleAlert } from '@/components/ui/icons';
import { ChartLine, ChartNoAxesColumn } from '@/components/ui/icons';
import { AXIS_STYLE, GRID_STYLE, PALETTE, TOOLTIP_STYLE } from '@/components/admin-ui/chart-style';
import { parseChartSpec } from './chart-spec';
import { axisOf, csvOf, isHorizontal, plotHeightOf, tableOf, viewOf, type Axis, type Cell, type View } from './chart-view';
import { RowsTable } from './RowsTable';

/** The first series in the accent. The order of the others keeps neighbours apart for a colour-blind person too. */
const SERIES_COLORS = ['hsl(var(--brand-default))', PALETTE.blue, PALETTE.pink, PALETTE.amber, PALETTE.purple, PALETTE.green];
const NAMES_WIDTH = 120;
const SURFACE = 'hsl(var(--card))';

function download({ name, csv }: { name: string; csv: string }) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'chart'
  }.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface TooltipEntry {
  dataKey?: unknown;
  value?: unknown;
  color?: string;
}

function ChartTooltip({
  active,
  payload,
  label,
  view,
}: {
  active?: boolean;
  payload?: ReadonlyArray<TooltipEntry>;
  label?: unknown;
  view: View;
}) {
  if (!active || !payload?.length) return null;
  const shown = view.spec.series.flatMap((series, index) => {
    const entry = payload.find((one) => one.dataKey === series.key);
    return typeof entry?.value === 'number' ? [{ series, color: SERIES_COLORS[index], value: entry.value }] : [];
  });
  return (
    <div style={{ ...TOOLTIP_STYLE, minWidth: 160 }}>
      <div className="text-[11px] font-medium text-muted-foreground">{view.xText(label as Cell)}</div>
      <ul className="mt-1 space-y-0.5">
        {shown.map(({ series, color, value }) => (
          <li key={series.key} className="flex items-center gap-2">
            <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />
            <span className="text-muted-foreground">{series.label}</span>
            <span className="ml-auto pl-3 font-mono tabular-nums text-foreground">{view.valueText(series, value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function marksOf({ spec, rows }: View, horizontal: boolean): ReactNode[] {
  const stacked = Boolean(spec.stacked) && spec.type !== 'line';
  const lastOnAxis = (axis: Axis) => spec.series.findLastIndex((series) => axisOf(series) === axis);
  return spec.series.map((series, index) => {
    const axis = axisOf(series);
    const shared = {
      dataKey: series.key,
      name: series.label,
      isAnimationActive: false,
      ...(horizontal ? { xAxisId: axis } : { yAxisId: axis }),
    };
    const color = SERIES_COLORS[index];
    if (spec.type === 'bar') {
      const rounded = !stacked || index === lastOnAxis(axis);
      const radius: [number, number, number, number] = !rounded ? [0, 0, 0, 0] : horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0];
      return (
        <Bar
          key={index}
          {...shared}
          fill={color}
          maxBarSize={24}
          radius={radius}
          stackId={stacked ? axis : undefined}
          stroke={stacked ? SURFACE : undefined}
          strokeWidth={stacked ? 2 : 0}
        />
      );
    }
    const line = {
      stroke: color,
      strokeWidth: 2,
      connectNulls: false,
      dot: rows.length < 2 ? { r: 4, fill: color } : false,
      activeDot: { r: 4, stroke: SURFACE, strokeWidth: 2 },
    };
    if (spec.type === 'area')
      return <Area key={index} {...shared} {...line} type="monotone" fill={color} fillOpacity={0.1} stackId={stacked ? axis : undefined} />;
    return <Line key={index} {...shared} {...line} type="monotone" />;
  });
}

/** The names beside the bars, each on one line. Long names get more room where the chart is wide, and are cut at its end.
 *  Recharts measures them with `style`, and ignores a size that has no unit. */
function NameAxis({ view: { spec, rows, xTick } }: { view: View }) {
  const chartWidth = useChartWidth() ?? 0;
  const longest = Math.max(...rows.map((row) => xTick(row[spec.x.key]).length));
  const width = Math.round(Math.max(NAMES_WIDTH, Math.min(longest * 6.5 + 10, chartWidth * 0.35)));
  return (
    <YAxis
      type="category"
      dataKey={spec.x.key}
      width={width}
      tick={({ x, y, fill, textAnchor, payload }) => (
        <Text
          className="recharts-cartesian-axis-tick-value"
          x={x}
          y={y}
          fill={fill}
          textAnchor={textAnchor}
          verticalAnchor="middle"
          width={width - 10}
          maxLines={1}
          style={{ fontSize: `${AXIS_STYLE.fontSize}px` }}
        >
          {xTick(payload.value as Cell)}
        </Text>
      )}
      {...AXIS_STYLE}
    />
  );
}

function Plot({ view }: { view: View }) {
  const { spec, rows, axes, axisFormat, xTick } = view;
  const horizontal = isHorizontal(spec);
  const Chart = { line: LineChart, area: AreaChart, bar: BarChart }[spec.type];
  const valueAxes = axes.map((axis) =>
    horizontal ? (
      <XAxis
        key={axis}
        xAxisId={axis}
        type="number"
        orientation={axis === 'left' ? 'bottom' : 'top'}
        tickFormatter={axisFormat(axis)}
        {...AXIS_STYLE}
      />
    ) : (
      <YAxis key={axis} yAxisId={axis} orientation={axis} tickFormatter={axisFormat(axis)} width={56} {...AXIS_STYLE} />
    ),
  );
  return (
    <ResponsiveContainer width="100%" height={plotHeightOf(view)}>
      <Chart data={rows} layout={horizontal ? 'vertical' : 'horizontal'} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barGap={2}>
        <CartesianGrid {...GRID_STYLE} vertical={horizontal} horizontal={!horizontal} />
        {horizontal ? <NameAxis view={view} /> : <XAxis dataKey={spec.x.key} tickFormatter={xTick} minTickGap={24} {...AXIS_STYLE} />}
        {valueAxes}
        <Tooltip
          content={(props) => <ChartTooltip {...props} view={view} />}
          cursor={
            spec.type === 'bar'
              ? { fill: 'hsl(var(--muted))', fillOpacity: 0.5 }
              : { stroke: 'hsl(var(--muted-foreground))', strokeDasharray: '3 3' }
          }
        />
        {marksOf(view, horizontal)}
      </Chart>
    </ResponsiveContainer>
  );
}

function Legend({ view: { spec, axes } }: { view: View }) {
  if (spec.series.length < 2) return null;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {spec.series.map((series, index) => (
        <li key={index} className="flex items-center gap-1.5">
          <span
            className={spec.type === 'line' ? 'h-0.5 w-3 rounded-full' : 'size-2 rounded-sm'}
            style={{ backgroundColor: SERIES_COLORS[index] }}
          />
          {series.label}
          {axes.length > 1 ? <span className="opacity-70">({axisOf(series)} axis)</span> : null}
        </li>
      ))}
    </ul>
  );
}

const TOGGLE =
  'rounded-md border border-border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground';

function Card({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: ReactNode }) {
  return (
    <div className="not-prose w-full overflow-hidden rounded-md border border-border">
      <p className="flex items-center gap-2 bg-muted/60 px-3 py-1.5 text-xs text-muted-foreground">
        <Icon className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{title}</span>
      </p>
      <div className="space-y-2 bg-card p-3 text-foreground">{children}</div>
    </div>
  );
}

/** The rows a spec carries even when it is invalid, so the fallback still has a table. */
function rowsOf(input: Record<string, unknown>): Array<Record<string, unknown>> {
  const data = Array.isArray(input.data) ? (input.data as unknown[]) : [];
  return data.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object' && !Array.isArray(row));
}

function Fallback({ input, error }: { input: Record<string, unknown>; error: string }) {
  const [table, setTable] = useState(false);
  const rows = rowsOf(input);
  return (
    <Card icon={TriangleAlert} title={typeof input.title === 'string' && input.title ? input.title : 'Chart'}>
      <p className="text-xs text-muted-foreground">Couldn&apos;t draw this chart</p>
      <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-muted-foreground">{error}</pre>
      {rows.length ? (
        <button type="button" aria-pressed={table} onClick={() => setTable(!table)} className={TOGGLE}>
          Table
        </button>
      ) : null}
      {table ? <RowsTable rows={rows} label="Chart data" /> : null}
    </Card>
  );
}

/** A chart Madison drew with `render_chart`: the call's input is the chart, so it shows before the result arrives. */
export function MadisonChart({ input }: { input: Record<string, unknown> }) {
  const parsed = useMemo(() => parseChartSpec(input), [input]);
  const view = useMemo(() => (parsed.ok ? viewOf(parsed.spec) : null), [parsed]);
  const [table, setTable] = useState(false);
  if (!parsed.ok || !view) return <Fallback input={input} error={parsed.ok ? '' : parsed.error} />;
  const { spec } = view;
  return (
    <Card icon={spec.type === 'bar' ? ChartNoAxesColumn : ChartLine} title={spec.title}>
      {spec.subtitle ? <p className="text-xs text-muted-foreground">{spec.subtitle}</p> : null}
      <Legend view={view} />
      <div role="img" aria-label={view.summary} data-export="plot" data-horizontal={isHorizontal(spec) || undefined}>
        <Plot view={view} />
      </div>
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground" title={spec.source}>
          {spec.source ? `Source: ${spec.source}` : null}
        </p>
        <span data-export="skip" className="flex items-center gap-2 print:hidden">
          <button type="button" aria-pressed={table} onClick={() => setTable(!table)} className={TOGGLE}>
            Table
          </button>
          <button type="button" onClick={() => download({ name: spec.title, csv: csvOf(view) })} className={TOGGLE}>
            CSV
          </button>
        </span>
      </div>
      {table ? (
        <div data-export="skip" className="print:hidden">
          <RowsTable rows={tableOf(view)} label="Chart data" />
        </div>
      ) : null}
    </Card>
  );
}
