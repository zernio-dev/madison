import { describe, expect, it } from 'vitest';
import { csvOf, viewOf } from './chart-view';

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
});
