// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ViewGroup, ViewItem, ViewLeaf } from '@madison/core/madison/setup/rule-view';
import { RuleConditions } from './RuleConditions';

afterEach(cleanup);

const leaf = (metric: string): ViewLeaf => ({ metric, window: 'today', op: '>', value: 5 });
const all = (...items: ViewItem[]): ViewGroup => ({ match: 'all', items });
const any = (...items: ViewItem[]): ViewGroup => ({ match: 'any', items });
/** Every AND and OR on the page, bars and lines, in the order of the page. */
const words = () => screen.queryAllByText(/^(AND|OR)$/).map(({ textContent }) => textContent);
const show = (group: ViewGroup) => render(<RuleConditions group={group} currency="USD" />);

describe('RuleConditions', () => {
  it('shows one condition as a row, with no bar', () => {
    show(all(leaf('spend')));
    expect(screen.getByText('Spend > 5 USD')).toBeTruthy();
    expect(screen.getByText('Today')).toBeTruthy();
    expect(screen.getByText('Today, spend is above 5 USD').className).toBe('sr-only');
    expect(words()).toEqual([]);
  });

  it('shows a group of two in one box with one bar', () => {
    show(all(leaf('spend'), leaf('clicks')));
    expect(words()).toEqual(['AND']);
    expect(within(screen.getByRole('list', { name: 'All of these must be true' })).getAllByRole('listitem')).toHaveLength(2);
  });

  it('puts OR on a line between two groups of 2 and 3, and a bar on each group', () => {
    show(any(all(leaf('spend'), leaf('clicks')), all(leaf('cpc'), leaf('ctr'), leaf('cpm'))));
    expect(words()).toEqual(['AND', 'OR', 'AND']);
    const outer = screen.getByRole('list', { name: 'One of these is enough' });
    const [two, three] = within(outer).getAllByRole('list', { name: 'All of these must be true' });
    expect(within(two).getAllByRole('listitem')).toHaveLength(2);
    expect(within(three).getAllByRole('listitem')).toHaveLength(3);
  });

  it('joins three groups with a line between each two', () => {
    show(all(any(leaf('spend'), leaf('clicks')), any(leaf('cpc'), leaf('ctr')), any(leaf('cpm'), leaf('cpa'))));
    expect(words()).toEqual(['OR', 'AND', 'OR', 'AND', 'OR']);
  });

  it('puts a box inside a box down to the deepest level of Zernio', () => {
    show(all(leaf('spend'), any(leaf('clicks'), all(leaf('cpc'), leaf('ctr')))));
    expect(words()).toEqual(['AND', 'OR', 'AND']);
    const deepest = within(within(screen.getAllByRole('list')[0]).getByRole('list', { name: 'One of these is enough' }));
    expect(deepest.getByRole('list', { name: 'All of these must be true' }).textContent).toContain('CPC');
  });

  it("shows a condition that Madison cannot read in Zernio's words, in its place", () => {
    show(all(leaf('spend'), { unknown: 'spend != 5, window today' }));
    expect(screen.getAllByRole('listitem')[1].textContent).toContain('spend != 5, window today');
  });

  it('shows nothing for a rule without conditions', () => {
    expect(show(all()).container.innerHTML).toBe('');
  });
});
