import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import type { MadisonDb } from '../types';

export interface Statement {
  text: string;
  values: unknown[];
}

/** A database that records every statement and answers each with `rows` (one array per statement, the last reused). */
export function fakeDb({ statements, rows = [] }: { statements: Statement[]; rows?: unknown[][][] }): MadisonDb {
  const client = {
    query: async (statement: Statement, params?: unknown[]) => {
      const answer = rows[Math.min(statements.length, rows.length - 1)] ?? [];
      statements.push({ text: statement.text, values: statement.values ?? params ?? [] });
      return { rows: answer, rowCount: answer.length, fields: [] };
    },
  };
  return drizzle(client as unknown as Client, { casing: 'snake_case' });
}

export const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, ' ');
