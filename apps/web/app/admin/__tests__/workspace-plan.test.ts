import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { describe, expect, it } from 'vitest';

import { madisonWorkspaces } from '@madison/core/db';

// One plan, `free`: the free tier with the caps of packages/core/limits. No billing, no paid tier.

const MIGRATIONS = fileURLToPath(new URL('../../../../../packages/core/drizzle', import.meta.url));
/** Its number changes when another migration lands first: the name stays. */
const PLAN_MIGRATION = /^\d{4}_workspace-plan-free$/;

/** The migrations folder up to the one before `PLAN_MIGRATION`, in a folder of its own. */
function migrationsBeforePlan(): string {
  const folder = mkdtempSync(join(tmpdir(), 'madison-plan-'));
  mkdirSync(join(folder, 'meta'));
  const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] };
  const at = journal.entries.findIndex((entry) => PLAN_MIGRATION.test(entry.tag));
  expect(at).toBeGreaterThan(0);
  writeFileSync(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries: journal.entries.slice(0, at) }));
  for (const file of readdirSync(MIGRATIONS)) if (file.endsWith('.sql')) copyFileSync(join(MIGRATIONS, file), join(folder, file));
  return folder;
}

describe('the plan of a workspace', () => {
  it('moves the workspaces of before to free, makes free the default, and refuses any other plan', async () => {
    const db = drizzle(new PGlite(), { casing: 'snake_case' });
    await migrate(db, { migrationsFolder: migrationsBeforePlan() });
    const now = new Date();
    await db.execute(
      sql`insert into madison_workspaces (id, name, slug, plan, status, created_at, updated_at) values ('old', 'Old', 'old', 'beta', 'active', ${now}, ${now})`,
    );
    await migrate(db, { migrationsFolder: MIGRATIONS });

    await db.insert(madisonWorkspaces).values({ id: 'new', name: 'New', slug: 'new', createdAt: now, updatedAt: now });
    const rows = await db
      .select({ id: madisonWorkspaces.id, plan: madisonWorkspaces.plan })
      .from(madisonWorkspaces)
      .orderBy(madisonWorkspaces.id);
    expect(rows).toEqual([
      { id: 'new', plan: 'free' },
      { id: 'old', plan: 'free' },
    ]);
    await expect(db.execute(sql`update madison_workspaces set plan = 'beta' where id = 'new'`)).rejects.toThrow();
    await expect(
      db.execute(
        sql`insert into madison_workspaces (id, name, slug, plan, created_at, updated_at) values ('paid', 'Paid', 'paid', 'pro', ${now}, ${now})`,
      ),
    ).rejects.toThrow();
  }, 30_000);
});
