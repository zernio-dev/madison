// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChartSpec, ReportContent } from '@madison/core/madison/chart-spec';
import { copyRichText, reportHtml, reportMarkdown } from './report-export';

const chart: ChartSpec = {
  type: 'bar',
  title: 'Spend by campaign',
  subtitle: 'Last 7 days',
  x: { key: 'campaign', type: 'category', label: 'Campaign' },
  series: [
    { key: 'spend', label: 'Spend', format: 'currency' },
    { key: 'clicks', label: 'Clicks' },
  ],
  data: [
    { campaign: 'Brand | EU', spend: 1234.5, clicks: 310 },
    { campaign: 'API', spend: 80, clicks: null },
  ],
  source: 'Google Ads',
};
const report: ReportContent = {
  title: 'Weekly report',
  summary: 'Spend up 12% on brand',
  blocks: [
    { type: 'markdown', text: '## Spend\n\nBrand carried the week.\n' },
    { type: 'chart', chart },
  ],
};

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('reportMarkdown', () => {
  it('keeps the text as written and turns each chart into a table of its data under its title', () => {
    expect(reportMarkdown(report)).toBe(
      [
        '# Weekly report',
        '',
        'Spend up 12% on brand',
        '',
        '## Spend',
        '',
        'Brand carried the week.',
        '',
        '### Spend by campaign',
        '',
        'Last 7 days',
        '',
        '| Campaign | Spend | Clicks |',
        '| --- | ---: | ---: |',
        '| Brand \\| EU | $1,234.50 | 310 |',
        '| API | $80.00 |  |',
        '',
        'Source: Google Ads',
        '',
      ].join('\n'),
    );
  });
  it('leaves out a summary the report does not have', () => {
    expect(reportMarkdown({ title: 'Audit', blocks: [{ type: 'markdown', text: 'Done' }] })).toBe('# Audit\n\nDone\n');
  });
});

function rendered(): HTMLElement {
  const node = document.createElement('div');
  node.innerHTML = `
    <div data-report-block="markdown"><div class="prose"><h2 class="x">Spend</h2><p data-streamdown="p">Brand carried the week.</p><button>Copy</button></div></div>
    <div data-report-block="chart"><div data-export="plot"><svg><rect fill="red"></rect></svg></div><span data-export="skip">Table CSV</span></div>`;
  document.body.append(node);
  return node;
}

describe('reportHtml', () => {
  it('takes the rendered text without controls or styling hooks, and each chart as a picture', async () => {
    const rasterize = vi.fn(async () => ({ src: 'data:image/png;base64,AAA', width: 600, height: 260 }));
    const html = await reportHtml({ report, node: rendered(), rasterize });
    expect(html).toBe(
      '<h1>Weekly report</h1><p>Spend up 12% on brand</p>' +
        '<div><h2>Spend</h2><p>Brand carried the week.</p></div>' +
        '<h3>Spend by campaign</h3><p>Last 7 days</p><img src="data:image/png;base64,AAA" width="600" height="260" alt="Spend by campaign"><p><em>Source: Google Ads</em></p>',
    );
    expect(rasterize).toHaveBeenCalledWith(expect.any(SVGSVGElement));
  });
  it('falls back to the chart data as a table when the chart cannot be drawn', async () => {
    const html = await reportHtml({ report, node: rendered(), rasterize: () => Promise.reject(new Error('no canvas')) });
    expect(html).toContain(
      '<table><thead><tr><th>Campaign</th><th>Spend</th><th>Clicks</th></tr></thead><tbody><tr><td>Brand | EU</td><td>$1,234.50</td><td>310</td></tr>',
    );
  });
});

describe('copyRichText', () => {
  it('writes HTML and plain text as one clipboard item', async () => {
    const write = vi.fn(async () => {});
    class FakeItem {
      constructor(public items: Record<string, Promise<Blob> | Blob>) {}
    }
    vi.stubGlobal('ClipboardItem', FakeItem);
    vi.stubGlobal('navigator', { clipboard: { write, writeText: vi.fn() } });
    await copyRichText({ html: Promise.resolve('<h1>Hi</h1>'), text: '# Hi' });
    const [[[item]]] = write.mock.calls as unknown as [[[FakeItem]]];
    expect(await (await item.items['text/html']).text()).toBe('<h1>Hi</h1>');
    expect(await (item.items['text/plain'] as Blob).text()).toBe('# Hi');
  });
  it('copies the plain text where the browser has no ClipboardItem', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('ClipboardItem', undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await copyRichText({ html: Promise.resolve('<h1>Hi</h1>'), text: '# Hi' });
    expect(writeText).toHaveBeenCalledWith('# Hi');
  });
});
