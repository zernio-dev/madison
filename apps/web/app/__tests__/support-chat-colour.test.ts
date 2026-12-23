import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

/** The black of the support chat (Crisp): the same list in the web app and the landing page, which share no package. */
const blackOf = (app: string) => {
  const css = readFileSync(join(import.meta.dirname, '../../..', app, 'app/globals.css'), 'utf8');
  return [...css.matchAll(/--crisp-color-theme-(\w+): ([^;]+);/g)].map(([, shade, value]) => [shade, value]);
};

it('has every shade of the chat in black, stronger than what Crisp writes on the element, in both apps', () => {
  const black = blackOf('web');
  // The shades that Crisp's own stylesheet uses.
  expect(black.map(([shade]) => shade)).toEqual(['100', '200', '500', '600', '700', '800', '900', 'reverse']);
  // Crisp needs "r, g, b", for `rgb(var(...), 0.15)`.
  for (const [shade, value] of black) expect(value, shade).toMatch(/^\d+, \d+, \d+ !important$/);
  expect(blackOf('landing')).toEqual(black);
});
