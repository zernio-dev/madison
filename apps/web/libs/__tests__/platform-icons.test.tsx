// @vitest-environment jsdom
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PLATFORM_COLORS, PlatformIcon, adNetworkKey, platformAppIconSrc, platformKey } from '@/libs/platform-icons';

// jsdom gives import.meta.url an http scheme, so the folder comes from this file's directory.
const PUBLIC = resolve(__dirname, '../../public');

describe('platform icons', () => {
  it('ships the app icon of every platform that has one, so the web app never asks for a missing file', () => {
    const missing = Object.keys(PLATFORM_COLORS)
      .map((platform) => platformAppIconSrc(platform))
      .filter((src): src is string => src !== undefined)
      .filter((src) => !existsSync(`${PUBLIC}${src}`));
    expect(missing).toEqual([]);
  });

  it.each([
    ['google', 'googleads'],
    ['googleads', 'googleads'],
    ['google_ads', 'googleads'],
    ['Google Ads', 'googleads'],
    ['meta', 'metaads'],
    ['metaads', 'metaads'],
    ['Meta Ads', 'metaads'],
    ['facebook', 'facebook'],
    ['x', 'twitter'],
    ['twitter', 'twitter'],
    ['X', 'twitter'],
    ['xads', 'xads'],
    ['instagram', 'instagram'],
    ['linkedin', 'linkedin'],
    ['linkedin_ads', 'linkedinads'],
    ['tiktok', 'tiktok'],
    ['TikTok Ads', 'tiktokads'],
  ])('reads the platform value %s as %s', (value, key) => {
    expect(platformKey(value)).toBe(key);
  });

  it.each([
    ['facebook', 'metaads'],
    ['instagram', 'metaads'],
    ['google', 'googleads'],
    ['linkedin', 'linkedinads'],
    ['twitter', 'xads'],
    ['x', 'xads'],
    ['metaads', 'metaads'],
  ])('reads the connection platform %s as the ad network %s in an ads view', (value, key) => expect(adNetworkKey(value)).toBe(key));

  it('draws the Google Ads and Meta app icons for the values Madison stores', () => {
    const { container: google } = render(<PlatformIcon platform="google" brand />);
    expect(google.querySelector('img')?.getAttribute('src')).toBe('/platform-logos/googleads-icon.webp');
    const { container: meta } = render(<PlatformIcon platform="meta" brand />);
    expect(meta.querySelector('img')?.getAttribute('src')).toBe('/platform-logos/meta-icon.webp');
  });

  it('draws a glyph for an alias without brand colours', () => {
    const { container } = render(<PlatformIcon platform="x" />);
    expect(container.querySelector('svg path')).not.toBeNull();
  });
});
