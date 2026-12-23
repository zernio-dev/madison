import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

const read = (file: string) => readFileSync(join(import.meta.dirname, '..', file), 'utf8');
const css = read('madison-accent.css');

/** The accent tokens of one theme: name to lightness. Each is a grey, so its lightness is its colour. */
function accentOf(selector: string): Record<string, number> {
  const block = css.slice(css.indexOf(`${selector} {`)).split('}')[0] ?? '';
  return Object.fromEntries([...block.matchAll(/--([\w-]+): 0 0% ([\d.]+)%;/g)].map(([, name, light]) => [name, Number(light) / 100]));
}

const luminance = (grey: number) => (grey <= 0.04045 ? grey / 12.92 : ((grey + 0.055) / 1.055) ** 2.4);
function contrast(a = 0, b = 0): number {
  const [high = 0, low = 0] = [luminance(a), luminance(b)].sort((one, other) => other - one);
  return (high + 0.05) / (low + 0.05);
}

it.each([
  ['light', ":root[data-look='v2']:not(.dark)", 1],
  ['dark', ":root[data-look='v2'].dark", 0.09],
])('has the accent of the %s theme in black and white, with words that a person can read on it', (_theme, selector, page) => {
  const accent = accentOf(selector);
  expect(Object.keys(accent).sort()).toEqual(['brand-default', 'brand-hover', 'brand-subtle', 'brand-text', 'primary-foreground']);
  expect(contrast(accent['primary-foreground'], accent['brand-default'])).toBeGreaterThan(4.5);
  expect(contrast(accent['primary-foreground'], accent['brand-hover'])).toBeGreaterThan(4.5);
  expect(contrast(accent['brand-text'], accent['brand-subtle'])).toBeGreaterThan(4.5);
  expect(contrast(accent['brand-text'], page)).toBeGreaterThan(4.5);
});

it('comes after the tokens that it changes, and outside the layers, so that it wins', () => {
  const imports = [...read('globals.css').matchAll(/@import '\.\/([\w-]+\.css)'/g)].map(([, file]) => file);
  expect(imports.indexOf('madison-accent.css')).toBeGreaterThan(imports.indexOf('product-tokens.css'));
  expect(imports).toContain('product-tokens.css');
  expect(css).not.toContain('@layer');
});
