// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MadisonChart } from './MadisonChart';

const CHAT_WIDTH = 700;
const PHONE_WIDTH = 330;
let width = CHAT_WIDTH;

// jsdom has no layout. The chart is as wide as `width`, and a letter is 6 pixels wide in the size of the axis, 9 in the size of the page.
beforeEach(() => {
  width = CHAT_WIDTH;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const letter = this.style.fontSize === '11px' ? 6 : 9;
    this.style.fontSize = '';
    return { width: (this.textContent ?? '').length * letter, height: 18 } as DOMRect;
  });
});
afterEach(() => vi.restoreAllMocks());

const campaigns = (count: number) => Array.from({ length: count }, (_, index) => `Campaign ${index + 1}`);
/** The names that the chart shows beside its bars. */
function namesOf(names: string[]) {
  const { container } = render(
    <MadisonChart
      input={{
        type: 'bar',
        orientation: 'horizontal',
        title: 'Spend by campaign',
        x: { key: 'campaign', type: 'category' },
        series: [{ key: 'spend', label: 'Spend' }],
        data: names.map((campaign, index) => ({ campaign, spend: 100 - index })),
      }}
    />,
  );
  return [...container.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')].map((one) => one.textContent);
}

describe('a horizontal bar chart', () => {
  it.each([1, 10, 11, 25])('shows the name of each of its %i bars', (count) => {
    expect(namesOf(campaigns(count))).toEqual(campaigns(count));
  });

  it('cuts a long name with an ellipsis, later where there is more room', () => {
    const name = 'Prospecting | Broad | Women 25-44 | Spring sale in all countries';
    const [chat] = namesOf([name, 'Shoes']);
    width = PHONE_WIDTH;
    const [phone, short] = namesOf([name, 'Shoes']);
    for (const cut of [chat, phone]) {
      expect(cut).toMatch(/…$/);
      expect(name.startsWith(cut!.slice(0, -1).trimEnd())).toBe(true);
    }
    expect(phone!.length).toBeLessThan(chat!.length);
    // The names of a phone have 110 pixels.
    expect(phone!.length).toBeGreaterThan(14);
    expect(short).toBe('Shoes');
  });

  it('keeps two campaigns with the same name', () => {
    expect(namesOf(['Shoes', 'Bags', 'Shoes'])).toEqual(['Shoes', 'Bags', 'Shoes']);
  });

  it('is the only chart that shrinks to the paper of the PDF', () => {
    const plotOf = (orientation: string) =>
      render(
        <MadisonChart
          input={{
            type: 'bar',
            orientation,
            title: 'Spend',
            x: { key: 'campaign', type: 'category' },
            series: [{ key: 'spend', label: 'Spend' }],
            data: [{ campaign: 'Shoes', spend: 1 }],
          }}
        />,
      ).container.querySelector('[data-export="plot"]');
    expect(plotOf('horizontal')?.hasAttribute('data-horizontal')).toBe(true);
    expect(plotOf('vertical')?.hasAttribute('data-horizontal')).toBe(false);
  });
});
