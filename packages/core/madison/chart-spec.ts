/** The chart Madison draws with `render_chart`, checked again here because a stored call can be replayed. Mirrors packages/chat-tools/src/chart.ts. */
import { z } from 'zod';

type ChartCell = string | number | null;

export interface ChartSpec {
  type: 'line' | 'area' | 'bar';
  title: string;
  subtitle?: string;
  x: { key: string; type: 'time' | 'category'; label?: string };
  series: Array<{ key: string; label: string; format?: 'number' | 'currency' | 'percent'; axis?: 'left' | 'right' }>;
  data: Array<Record<string, ChartCell>>;
  stacked?: boolean;
  orientation?: 'vertical' | 'horizontal';
  currency?: string;
  source?: string;
}
export type ChartFormat = NonNullable<ChartSpec['series'][number]['format']>;

const cell = z.union([z.string(), z.number(), z.null()]);

const chartSpecSchema: z.ZodType<ChartSpec> = z
  .object({
    type: z.enum(['line', 'area', 'bar']),
    title: z.string().min(1).max(120),
    subtitle: z.string().optional(),
    x: z.object({ key: z.string().min(1), type: z.enum(['time', 'category']), label: z.string().optional() }),
    series: z
      .array(
        z.object({
          key: z.string().min(1),
          label: z.string(),
          format: z.enum(['number', 'currency', 'percent']).optional(),
          axis: z.enum(['left', 'right']).optional(),
        }),
      )
      .min(1)
      .max(6),
    data: z.array(z.record(z.string(), cell)).min(1).max(500),
    stacked: z.boolean().optional(),
    orientation: z.enum(['vertical', 'horizontal']).optional(),
    currency: z
      .string()
      .regex(/^[A-Za-z]{3}$/, 'Expected an ISO 4217 code like USD')
      .optional(),
    source: z.string().optional(),
  })
  .superRefine((spec, ctx) => {
    const present = (key: string) => spec.data.some((row) => key in row);
    if (!present(spec.x.key)) ctx.addIssue({ code: 'custom', path: ['x', 'key'], message: `No row has the x key "${spec.x.key}"` });
    spec.series.forEach(({ key }, index) => {
      if (!present(key)) ctx.addIssue({ code: 'custom', path: ['series', index, 'key'], message: `No row has the series key "${key}"` });
    });
    spec.data.forEach((row, index) => {
      for (const { key } of spec.series) {
        const value = row[key];
        if (value !== undefined && value !== null && typeof value !== 'number')
          ctx.addIssue({ code: 'custom', path: ['data', index, key], message: `"${key}" must be a number or null` });
      }
      const x = row[spec.x.key];
      if (spec.x.type === 'time' && x !== undefined && x !== null && (typeof x !== 'string' || Number.isNaN(Date.parse(x)))) {
        ctx.addIssue({ code: 'custom', path: ['data', index, spec.x.key], message: `"${spec.x.key}" must be an ISO date` });
      }
    });
    const formats = new Set(spec.series.map((one) => one.format ?? 'number'));
    if (formats.size > 2) ctx.addIssue({ code: 'custom', path: ['series'], message: 'At most two formats, one per axis' });
  });

/** The spec, or every problem with it as one readable line each. */
export function parseChartSpec(input: unknown): { ok: true; spec: ChartSpec } | { ok: false; error: string } {
  const parsed = chartSpecSchema.safeParse(input);
  if (parsed.success) return { ok: true, spec: parsed.data };
  return {
    ok: false,
    error: parsed.error.issues
      .slice(0, 5)
      .map((issue) => (issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message))
      .join('\n'),
  };
}

/** What Madison publishes with `publish_report`. Mirrors packages/chat-tools/src/report.ts: keep the limits in step. */
const REPORT_ID = /^[0-9a-f]{24}$/;
/** Wider than the tool, which refuses each form of a picture: a report that was published before stays in its chat. The page draws no picture. */
const MARKDOWN_IMAGE = /!\[[^\]]*\]\([^)]*\)/;

const reportBlockSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('markdown'),
    text: z
      .string()
      .min(1)
      .max(50_000)
      .refine((text) => !MARKDOWN_IMAGE.test(text), 'Markdown images are not allowed'),
  }),
  z.object({ type: z.literal('chart'), chart: chartSpecSchema }),
]);

export const reportSchema = z.object({
  reportId: z.string().regex(REPORT_ID).optional(),
  title: z.string().min(1).max(120),
  summary: z
    .string()
    .max(200)
    .regex(/^[^\r\n]*$/, 'One line')
    .optional(),
  blocks: z.array(reportBlockSchema).min(1).max(60),
});
export type ReportContent = z.infer<typeof reportSchema>;
export type ReportBlock = ReportContent['blocks'][number];

/** The `session.report` payload: the content plus the id and revision the service gave it. */
export const reportEventSchema = reportSchema.extend({ reportId: z.string().regex(REPORT_ID), revision: z.number().int().positive() });
export type ReportEvent = z.infer<typeof reportEventSchema>;
