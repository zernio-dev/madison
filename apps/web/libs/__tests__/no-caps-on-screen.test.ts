import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const WEB = path.resolve(__dirname, '../..');
const SKIPPED = /(?:^|\/)(?:__tests__|node_modules)\/|\.test\.tsx?$/;
const sources = (folder: string): string[] =>
  (readdirSync(path.join(WEB, folder), { recursive: true }) as string[])
    .map((file) => `${folder}/${file}`)
    .filter((file) => /\.tsx?$/.test(file) && !SKIPPED.test(file));
const read = (file: string) => readFileSync(path.join(WEB, file), 'utf8');

/**
 * A person of the cloud never sees a safety cap of the workspace: no number, no meter, no share. Only the staff page may read the caps,
 * and the server files here, which send none of them to a browser. The staff route answers the server of Zernio's admin, never a person.
 */
const MAY_READ_CAPS = [
  'app/api/staff/workspace-actions/route.ts',
  'libs/auth/cloud-auth.ts',
  'libs/auth/config.ts',
  'worker/cloud-stores.ts',
];

describe('the caps of a hosted workspace', () => {
  const files = ['app', 'components', 'libs', 'worker'].flatMap(sources).filter((file) => !file.startsWith('app/admin/'));

  it('are read by no page and no route for people', () => {
    expect(files.length).toBeGreaterThan(300);
    const readers = files.filter((file) => /@madison\/core\/limits\/(?!retry-time')/.test(read(file)));
    expect(readers.sort()).toEqual(MAY_READ_CAPS);
  });

  it('are in no words of a page', () => {
    const words = /agent time|reached its limit of|\bused today\b|% full|near(?:ly)? (?:at )?(?:the|its) limit|tokens? (?:a|per) day/i;
    // A comment is not on the page. A rule has limits of its own, which the person sets.
    const code = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
    expect(files.filter((file) => !file.startsWith('app/(app)/rules/') && words.test(code(file)))).toEqual([]);
  });
});
