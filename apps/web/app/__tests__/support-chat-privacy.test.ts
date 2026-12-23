import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const APP = join(import.meta.dirname, '..');
const files = readdirSync(APP, { recursive: true, encoding: 'utf8' })
  .filter((path) => /\.tsx?$/.test(path) && !path.includes('__tests__') && !path.includes('.test.'))
  .map((path) => ({ path, source: readFileSync(join(APP, path), 'utf8') }));

/** The support chat (Crisp) reads the title of the page, and can show the page to the support team: apps/web/README.md. */
describe('what the support chat can read of a page', () => {
  it('masks the text of every page, also a new one: each <body> has data-browsing-ignore', () => {
    const bodies = files.flatMap(({ path, source }) => (source.match(/<body\b[^>]*/g) ?? []).map((tag) => ({ path, tag })));
    expect(bodies.length).toBeGreaterThan(0);
    for (const { path, tag } of bodies) expect(tag, path).toContain('data-browsing-ignore');
  });

  it('has only fixed words in the page titles: no name of a chat, a company or an account', () => {
    // A title that a page builds needs `generateMetadata` or `document.title`. Only the root layout has one, for the address of the image.
    const built = files.filter(({ source }) => /generateMetadata|document\.title/.test(source)).map(({ path }) => path);
    expect(built).toEqual(['layout.tsx']);
    const titles = files.flatMap(({ source }) => source.match(/export const metadata\b[^;]*;/g) ?? []);
    expect(titles.length).toBeGreaterThan(5);
    for (const title of titles) expect(title).not.toMatch(/`|\$\{|title: (?!')/);
  });
});
