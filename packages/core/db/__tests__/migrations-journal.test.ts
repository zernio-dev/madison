import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { missingMigrations, unknownMigrations } from '../migrate';

const FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url).href);
const { entries } = JSON.parse(readFileSync(`${FOLDER}/meta/_journal.json`, 'utf8')) as {
  entries: { idx: number; tag: string; when: number }[];
};

// drizzle applies a migration only when its `when` is later than that of the newest one in the database. It skips any other with no
// error, so a wrong time here is a table or a function that is missing in production.
describe('the journal of the migrations', () => {
  it('has each migration later than the one before it. If yours is not: take it out, rebase and generate it again', () => {
    const wrong = entries.filter((entry, i) => i > 0 && entry.when <= entries[i - 1]!.when);
    expect(wrong.map((entry) => entry.tag)).toEqual([]);
  });

  it('has no time in the future: the next migration, made before that time, would be skipped', () => {
    expect(entries.filter((entry) => entry.when > Date.now()).map((entry) => entry.tag)).toEqual([]);
  });

  it('numbers them in order, one for each file', () => {
    expect(entries.map((entry) => entry.idx)).toEqual(entries.map((_, i) => i));
    expect(entries.map((entry) => Number(entry.tag.slice(0, 4)))).toEqual(entries.map((_, i) => i));
    expect(entries.map((entry) => `${entry.tag}.sql`)).toEqual(
      readdirSync(FOLDER)
        .filter((file) => file.endsWith('.sql'))
        .sort(),
    );
  });
});

const file = (folderMillis: number, hash: string) => ({ folderMillis, hash, sql: [], bps: true });

describe('missingMigrations', () => {
  it('finds one that was skipped, also in the middle, and takes one with the same time or the same content as there', () => {
    const files = [file(1, 'a'), file(2, 'b'), file(3, 'c'), file(4, 'd')];
    const applied = [
      { hash: 'a', created_at: '1' },
      { hash: 'edited comment', created_at: '3' },
      { hash: 'd', created_at: '99' },
    ];
    expect(missingMigrations(files, applied).map((one) => one.hash)).toEqual(['b']);
    expect(missingMigrations(files, [])).toHaveLength(4);
  });
});

describe('unknownMigrations', () => {
  it('finds those that a newer version made, and none on a database of this version or an older one', () => {
    const files = [file(1, 'a'), file(2, 'b')];
    const applied = [
      { hash: 'a', created_at: '1' },
      { hash: 'edited comment', created_at: '2' },
      { hash: 'c', created_at: '3' },
    ];
    expect(unknownMigrations(files, applied).map((one) => one.hash)).toEqual(['c']);
    expect(unknownMigrations(files, applied.slice(0, 1))).toEqual([]);
  });
});
