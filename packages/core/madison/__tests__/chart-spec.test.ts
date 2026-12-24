import { describe, expect, it } from 'vitest';
import { parseChartSpec, reportEventSchema, reportSchema } from '../chart-spec';

const valid = {
  type: 'line',
  title: 'CPC by day',
  x: { key: 'date', type: 'time' },
  series: [
    { key: 'cpc', label: 'CPC', format: 'currency' },
    { key: 'clicks', label: 'Clicks', axis: 'right' },
  ],
  data: [
    { date: '2026-10-01', cpc: 1.2, clicks: 40 },
    { date: '2026-10-02', cpc: null, clicks: 38 },
  ],
  source: 'Zernio · Google Ads, Oct 1 to Oct 2',
};
const failure = (input: unknown) => {
  const parsed = parseChartSpec(input);
  return parsed.ok ? null : parsed.error;
};

describe('parseChartSpec', () => {
  it('takes a valid spec as it is', () => {
    expect(parseChartSpec(valid)).toEqual({ ok: true, spec: valid });
    expect(
      parseChartSpec({
        ...valid,
        type: 'bar',
        x: { key: 'date', type: 'category' },
        orientation: 'horizontal',
        stacked: true,
        currency: 'eur',
      }).ok,
    ).toBe(true);
  });

  it('refuses a series or x key no row has', () => {
    expect(failure({ ...valid, series: [...valid.series, { key: 'ctr', label: 'CTR' }] })).toBe(
      'series.2.key: No row has the series key "ctr"',
    );
    expect(failure({ ...valid, x: { key: 'day', type: 'time' } })).toBe('x.key: No row has the x key "day"');
  });

  it('refuses no rows, more than 500, no series and more than 6', () => {
    expect(failure({ ...valid, data: [] })).toMatch(/^data: /);
    expect(failure({ ...valid, data: Array.from({ length: 501 }, () => valid.data[0]) })).toMatch(/^data: .*500/);
    expect(failure({ ...valid, series: [] })).toMatch(/^series: /);
    expect(failure({ ...valid, series: Array.from({ length: 7 }, () => valid.series[1]) })).toMatch(/^series: .*6/);
  });

  it('refuses a value that is not a number or null', () => {
    expect(failure({ ...valid, data: [{ date: '2026-10-01', cpc: '1.2', clicks: 40 }] })).toBe(
      'data.0.cpc: "cpc" must be a number or null',
    );
  });

  it('refuses three formats', () => {
    expect(failure({ ...valid, series: [...valid.series, { key: 'cpc', label: 'Share', format: 'percent' }] })).toBe(
      'series: At most two formats, one per axis',
    );
  });

  it('refuses a time x that is not a date, and takes any label on a category x', () => {
    expect(failure({ ...valid, data: [{ date: 'yesterday', cpc: 1, clicks: 2 }] })).toBe('data.0.date: "date" must be an ISO date');
    expect(failure({ ...valid, x: { key: 'date', type: 'category' }, data: [{ date: 'Bike bags', cpc: 1, clicks: 2 }] })).toBeNull();
  });

  it('refuses a title over 120 characters, an unknown type and a bad currency', () => {
    expect(failure({ ...valid, title: 'x'.repeat(121) })).toMatch(/^title: /);
    expect(failure({ ...valid, type: 'pie' })).toMatch(/^type: /);
    expect(failure({ ...valid, currency: 'dollars' })).toBe('currency: Expected an ISO 4217 code like USD');
    expect(failure(null)).toBeTruthy();
  });
});

describe('reportSchema', () => {
  const report = {
    title: 'Weekly report',
    summary: 'Spend up 12%',
    blocks: [
      { type: 'markdown', text: '## Spend' },
      { type: 'chart', chart: valid },
    ],
  };
  it('takes markdown and chart blocks in order', () => {
    expect(reportSchema.parse(report)).toEqual(report);
  });
  it('holds the service limits: a summary on one line, no markdown images, a checked chart, a lowercase hex id', () => {
    expect(reportSchema.safeParse({ ...report, summary: 'one\ntwo' }).success).toBe(false);
    const takes = (text: string) => reportSchema.safeParse({ ...report, blocks: [{ type: 'markdown', text }] }).success;
    expect(takes('See ![chart](x.png)')).toBe(false);
    // Reports that were published with these stay in their chats.
    for (const text of ['12 `<img>` tags have no alt text', '12 <img> tags', 'rows![0]']) expect(takes(text), text).toBe(true);
    expect(
      reportSchema.safeParse({ ...report, blocks: [{ type: 'chart', chart: { ...valid, x: { key: 'day', type: 'time' } } }] }).success,
    ).toBe(false);
    expect(reportSchema.safeParse({ ...report, reportId: 'AAAAAAAAAAAAAAAAAAAAAAAA' }).success).toBe(false);
    expect(reportSchema.safeParse({ ...report, blocks: [] }).success).toBe(false);
  });
  it('needs the id and revision on the stored event', () => {
    expect(reportEventSchema.safeParse(report).success).toBe(false);
    expect(reportEventSchema.safeParse({ ...report, reportId: 'a'.repeat(24), revision: 2 }).success).toBe(true);
  });
});
