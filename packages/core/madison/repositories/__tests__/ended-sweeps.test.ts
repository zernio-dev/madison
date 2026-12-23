import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { describe, expect, it } from 'vitest';
import { countEndedSweeps } from '../ended-sweeps';

describe('countEndedSweeps', () => {
  it('counts the sweeps of the kind on the account since the hour that ended, but not one closed as abandoned', async () => {
    const statements: Array<{ text: string; values: unknown[] }> = [];
    const client = {
      query: async (statement: { text: string; values?: unknown[] }, params?: unknown[]) => {
        statements.push({ text: statement.text, values: statement.values ?? params ?? [] });
        return { rows: [[2]], rowCount: 1, fields: [] };
      },
    };
    const db = drizzle(client as unknown as Client, { casing: 'snake_case' });
    const since = new Date('2026-12-21T06:00:00Z');
    expect(await countEndedSweeps(db, { workspaceId: 'acme', customerId: '111', kind: 'daily', since })).toBe(2);
    const text = statements[0].text.replace(/\s+/g, ' ');
    expect(text).toContain('"madison_sweeps"."workspace_id" = $1');
    expect(text).toContain('"madison_sweeps"."status" <> $5');
    expect(text).toContain(`("madison_sweeps"."status" <> $6 or coalesce("madison_sweeps"."error", '') not like 'abandoned:%')`);
    expect(statements[0].values).toEqual(['acme', '111', 'daily', since.toISOString(), 'running', 'failed']);
  });
});
