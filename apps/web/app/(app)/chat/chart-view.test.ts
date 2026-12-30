import { describe, expect, it } from 'vitest';
import { csvOf, plotHeightOf, viewOf } from './chart-view';

describe('csvOf', () => {
  it('guards the texts of a chart, and keeps its numbers', () => {
    const view = viewOf({
      type: 'bar',
      title: 'Spend',
      x: { key: 'campaign', type: 'category' },
      series: [{ key: 'spend', label: '=Spend' }],
      data: [
        { campaign: '=HYPERLINK("x")', spend: -5 },
        { campaign: 'a\rb', spend: null },
      ],
    } as never);
    expect(csvOf(view).split('\r\n').slice(1)).toEqual([`"'=HYPERLINK(""x"")",-5`, '"a\rb",', '']);
    expect(csvOf(view).split('\r\n')[0]).toContain("'=Spend");
  });

  it('opens with one byte order mark, so Excel reads € and accents', () => {
    const csv = csvOf(
      viewOf({
        type: 'bar',
        title: 'Spend',
        x: { key: 'campaign', type: 'category' },
        series: [{ key: 'spend', label: 'Spend €' }],
        data: [{ campaign: 'Málaga', spend: 5 }],
      } as never),
    );
    expect(csv.lastIndexOf('\uFEFF')).toBe(0);
    expect(csv).toContain('Spend €');
    expect(csv).toContain('Málaga,5');
  });
});

describe('plotHeightOf', () => {
  const heightOf = ({ campaigns, ...spec }: { campaigns: number; type: string; orientation?: string }) =>
    plotHeightOf(
      viewOf({
        ...spec,
        title: 'Spend',
        x: { key: 'campaign', type: 'category' },
        series: [{ key: 'spend', label: 'Spend' }],
        data: Array.from({ length: campaigns }, (_, index) => ({ campaign: `Campaign ${index}`, spend: index })),
      } as never),
    );

  it('gives each horizontal bar room for its name', () => {
    expect(heightOf({ type: 'bar', orientation: 'horizontal', campaigns: 5 })).toBe(260);
    expect(heightOf({ type: 'bar', orientation: 'horizontal', campaigns: 20 })).toBe(558);
  });

  it('keeps a chart with many bars on one page of the PDF', () => {
    expect(heightOf({ type: 'bar', orientation: 'horizontal', campaigns: 500 })).toBe(800);
  });

  it('keeps the height of the other charts', () => {
    expect(heightOf({ type: 'bar', campaigns: 60 })).toBe(260);
    // An orientation counts only for bars.
    expect(heightOf({ type: 'line', orientation: 'horizontal', campaigns: 60 })).toBe(260);
  });
});
