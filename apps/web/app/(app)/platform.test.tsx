// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PlatformBadge, PlatformLogo, PlatformProvider } from './platform';

describe('PlatformBadge', () => {
  it('shows the ad network icon next to its name', () => {
    const { container } = render(<PlatformBadge platform="meta" />);
    expect(screen.getByText('Meta')).toBeTruthy();
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/platform-logos/meta-icon.webp');
  });

  it('stays hidden while the page is narrowed to one platform, unless asked to stay', () => {
    const { container, rerender } = render(
      <PlatformProvider value="google">
        <PlatformBadge platform="google" />
      </PlatformProvider>,
    );
    expect(container.textContent).toBe('');
    rerender(
      <PlatformProvider value="google">
        <PlatformBadge platform="google" always />
      </PlatformProvider>,
    );
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/platform-logos/googleads-icon.webp');
  });
});

describe('PlatformLogo', () => {
  it('says the name of its platform to a screen reader', () => {
    render(<PlatformLogo platform="google" />);
    expect(screen.getByRole('img', { name: 'Google' })).toBeTruthy();
  });
});
