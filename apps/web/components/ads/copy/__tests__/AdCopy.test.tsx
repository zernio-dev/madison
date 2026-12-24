// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdCopy, joinLines } from '../AdCopy';
import type { AdCopyModel } from '../ad-copy';

vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const writeText = vi.fn(async () => {});
Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

afterEach(() => writeText.mockClear());

const google: AdCopyModel = {
  platform: 'google',
  preview: 'search',
  finalUrl: 'https://www.example.com/cargo-bike',
  groups: [
    {
      kind: 'headline',
      label: 'Headlines',
      limit: 30,
      hard: true,
      lines: [
        { text: 'Acme Family Cargo Bikes', pin: 1, status: 'kept' },
        { text: 'Take the Kids to School on a Cargo Bike', pin: null, status: 'removed' },
        { text: 'Free Test Rides Today', pin: null, status: 'added' },
        { text: 'This Headline Is Far Too Long For Google', pin: null, status: 'added' },
        ...['Four', 'Five', 'Six', 'Seven'].map((text) => ({ text, pin: null, status: 'kept' as const })),
      ],
    },
    {
      kind: 'path',
      label: 'Display path',
      limit: 15,
      hard: true,
      lines: [{ text: 'cargo-bike', pin: null, status: 'kept', label: 'Path 1' }],
    },
  ],
};

describe('AdCopy', () => {
  it('shows each line with its length against the limit, and marks the one Google would refuse', () => {
    render(<AdCopy model={google} />);
    const headlines = within(screen.getByRole('group', { name: 'Headlines' }));
    expect(headlines.getByText('23/30')).toBeTruthy();
    const over = headlines.getByText('40/30');
    expect(over.querySelector('[data-mark="error"]')).toBeTruthy();
    expect(over.getAttribute('title')).toBe('40 of 30 characters, 10 over the limit');
    expect(headlines.getByText('1 over the limit')).toBeTruthy();
  });

  it('shows the pin, and an edit as added and struck-through removed lines', () => {
    render(<AdCopy model={google} />);
    expect(screen.getByText('Pin 1')).toBeTruthy();
    const removed = screen.getByText('Take the Kids to School on a Cargo Bike');
    expect(removed.className).toContain('line-through');
    expect(removed.closest('li')?.textContent).toContain('Removed:');
    expect(screen.getByText('Free Test Rides Today').closest('li')?.textContent).toContain('Added:');
  });

  it('copies one line, and every line the ad keeps with Copy all', () => {
    render(<AdCopy model={google} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy "Free Test Rides Today"' }));
    expect(writeText).toHaveBeenLastCalledWith('Free Test Rides Today');
    expect(screen.queryByRole('button', { name: 'Copy "Take the Kids to School on a Cargo Bike"' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Copy all headlines' }));
    expect(writeText).toHaveBeenLastCalledWith(
      ['Acme Family Cargo Bikes', 'Free Test Rides Today', 'This Headline Is Far Too Long For Google', 'Four', 'Five', 'Six', 'Seven'].join(
        '\n',
      ),
    );
  });

  it('folds a long group after five kept lines, and never folds what an edit adds or removes', () => {
    const edit: AdCopyModel = {
      ...google,
      groups: [
        {
          ...google.groups[0],
          lines: [
            ...['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven'].map((text) => ({ text, pin: null, status: 'kept' as const })),
            { text: 'Re-pinned', pin: 2, status: 'kept', pinBefore: null },
            { text: 'Brand new', pin: null, status: 'added' },
            { text: 'Gone now', pin: null, status: 'removed' },
          ],
        },
      ],
    };
    render(<AdCopy model={edit} />);
    expect(screen.queryByText('Six')).toBeNull();
    expect(screen.getByText('Brand new')).toBeTruthy();
    expect(screen.getByText('Re-pinned')).toBeTruthy();
    expect(screen.getByText('Gone now')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }));
    expect(screen.getByText('Seven')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show less' })).toBeTruthy();
  });

  it('copies lines one per line, with a blank line between them when a line has breaks of its own', () => {
    expect(joinLines(['A', 'B'])).toBe('A\nB');
    expect(joinLines(['One.\n\nTwo.', 'Three.'])).toBe('One.\n\nTwo.\n\nThree.');
  });

  it('offers no preview when the copy is not a whole ad', () => {
    render(<AdCopy model={{ ...google, preview: null }} />);
    expect(screen.queryByRole('button', { name: /Preview/ })).toBeNull();
  });

  it('previews the search ad behind a toggle, with the pinned headline first and the paths in the URL', () => {
    render(<AdCopy model={google} />);
    expect(screen.queryByRole('figure', { name: 'Search ad preview' })).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Preview search ad' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const preview = within(screen.getByRole('figure', { name: 'Search ad preview' }));
    expect(preview.getByText('example.com › cargo-bike')).toBeTruthy();
    expect(preview.getByText('Acme Family Cargo Bikes | Free Test Rides Today | This Headline Is Far Too Long For Google')).toBeTruthy();
  });

  it('marks Meta text past its display length as may be cut, and previews a feed ad', () => {
    const meta: AdCopyModel = {
      platform: 'meta',
      preview: 'feed',
      finalUrl: null,
      groups: [
        {
          kind: 'primaryText',
          label: 'Primary text',
          limit: 125,
          hard: false,
          lines: [{ text: 'x'.repeat(130), pin: null, status: 'kept' }],
        },
        { kind: 'cta', label: 'Call to action', limit: null, hard: false, lines: [{ text: 'Sign up', pin: null, status: 'kept' }] },
      ],
    };
    render(<AdCopy model={meta} />);
    expect(screen.getByText('130/125').querySelector('[data-mark="warning"]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Preview feed ad/ }));
    expect(within(screen.getByRole('figure', { name: 'Feed ad preview' })).getByText('Sign up')).toBeTruthy();
  });
});
