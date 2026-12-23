// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { BulletSection } from './ReportSections';

afterEach(cleanup);

describe('BulletSection', () => {
  it('lists each item under its heading', () => {
    render(<BulletSection title="Worth noticing" items={['Bike bags carries the day', 'Generic is drifting']} />);

    expect(screen.getByRole('heading', { name: 'Worth noticing' })).toBeTruthy();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Bike bags carries the day', 'Generic is drifting']);
  });

  it('renders nothing when there are no items', () => {
    const { container } = render(<BulletSection title="What changed" items={[]} />);

    expect(container.textContent).toBe('');
  });
});
