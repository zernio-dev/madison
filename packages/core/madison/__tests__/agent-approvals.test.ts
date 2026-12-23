import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The repository is replaced by an in-memory table with the same rules (one row per tool call, used once), so these
// tests follow an approval from the staff click to the write.
type Row = {
  workspaceId: string;
  sessionId: string;
  toolUseId: string;
  toolName: string;
  inputHash: string;
  approvedBy: string;
  approvedAt: Date;
  usedAt: Date | null;
};
const h = vi.hoisted(() => ({ rows: [] as Row[], getAgentOpenRequests: vi.fn(), info: vi.fn() }));
vi.mock('@madison/core/db', () => ({ getDb: () => ({ fake: true }) }));
vi.mock('@madison/core/logger', () => ({ logger: { info: h.info, warn: vi.fn(), error: vi.fn() } }));
vi.mock('../services/agent-client', () => ({ getAgentOpenRequests: h.getAgentOpenRequests }));
vi.mock('../repositories/agent-approvals.repository', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  deleteUnusedAgentApproval: async (_db: unknown, { sessionId, toolUseId }: { sessionId: string; toolUseId: string }) => {
    h.rows = h.rows.filter((r) => !(r.sessionId === sessionId && r.toolUseId === toolUseId && !r.usedAt));
  },
  insertAgentApproval: async (_db: unknown, row: Omit<Row, 'usedAt'>) => {
    if (h.rows.some((r) => r.sessionId === row.sessionId && r.toolUseId === row.toolUseId)) return false;
    h.rows.push({ ...row, usedAt: null });
    return true;
  },
  findAgentApproval: async (_db: unknown, { sessionId, toolUseId }: { sessionId: string; toolUseId: string }) =>
    h.rows.find((r) => r.sessionId === sessionId && r.toolUseId === toolUseId) ?? null,
  useAgentApproval: async (
    _db: unknown,
    q: { sessionId: string; toolUseId: string; toolName: string; inputHash: string; approvedAfter: Date; now: Date },
  ) => {
    const row = h.rows.find(
      (r) =>
        r.sessionId === q.sessionId &&
        r.toolUseId === q.toolUseId &&
        r.toolName === q.toolName &&
        r.inputHash === q.inputHash &&
        !r.usedAt &&
        r.approvedAt > q.approvedAfter,
    );
    if (!row) return null;
    row.usedAt = q.now;
    return row;
  },
}));

import { ApiError } from '@madison/core/api/errors';
import {
  AGENT_APPROVAL_TTL_MS,
  claimAgentApproval,
  hashAgentInput,
  recordAgentApproval,
  withdrawAgentApproval,
  withdrawAgentApprovalForRequest,
} from '../agent-actions/approvals';
import { useAgentApproval } from '../repositories/agent-approvals.repository';

const SESSION_ID = '65f0000000000000000000ab';
const ROUTINE_ID = '65f0000000000000000000cd';
const NOW = new Date('2026-12-10T10:00:00Z');
const input = { routineId: ROUTINE_ID, enabled: false };
const card = (overrides: object = {}) => ({
  requestId: 'r1',
  kind: 'permission',
  toolUseId: 'toolu_1',
  toolName: 'mcp__madison__edit_routine',
  input,
  ...overrides,
});
const approve = (requestId = 'r1', shownInput: unknown = { enabled: false, routineId: ROUTINE_ID }) =>
  recordAgentApproval({ workspaceId: 'zernio', sessionId: SESSION_ID, requestId, approvedBy: 'ana@example.com', shownInput, now: NOW });
const claim = (overrides: Partial<Parameters<typeof claimAgentApproval>[0]> = {}) =>
  claimAgentApproval({
    workspaceId: 'zernio',
    sessionId: SESSION_ID,
    toolUseId: 'toolu_1',
    tool: 'edit_routine',
    input,
    now: new Date(NOW.getTime() + 5_000),
    ...overrides,
  });
const refusal = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).status).toBe(403);
  return (error as ApiError).message;
};

beforeEach(() => {
  h.rows.length = 0;
  vi.clearAllMocks();
  h.getAgentOpenRequests.mockResolvedValue([card()]);
});

describe('hashAgentInput', () => {
  it('ignores key order and absent keys, not values', () => {
    expect(hashAgentInput({ a: 1, b: { c: 2, d: 3 } })).toBe(hashAgentInput({ b: { d: 3, c: 2 }, a: 1, e: undefined }));
    expect(hashAgentInput({ a: 1 })).not.toBe(hashAgentInput({ a: 2 }));
    expect(hashAgentInput(undefined)).toBe(hashAgentInput({}));
  });
  it('is the same for a text before and after it was stored, with a sign that Postgres refuses', () => {
    expect(hashAgentInput({ 'na\0me': ['Sold \ud83d'] })).toBe(hashAgentInput({ 'na\ufffdme': ['Sold \ufffd'] }));
    expect(hashAgentInput({ name: 'Sold \ud83d\ude00' })).not.toBe(hashAgentInput({ name: 'Sold \ufffd' }));
  });
  it('makes two inputs the same only where Postgres refuses the sign: every other difference counts', () => {
    const stored = hashAgentInput({ name: 'x\ufffdx' });
    const same: number[] = [];
    for (let unit = 0; unit <= 0xffff; unit++) if (hashAgentInput({ name: `x${String.fromCharCode(unit)}x` }) === stored) same.push(unit);
    // A NUL, the 2,048 halves of an emoji, and the sign that stands for them.
    expect(same).toEqual([0, ...Array.from({ length: 0x800 }, (_, i) => 0xd800 + i), 0xfffd]);
    const different = [
      'x',
      'xx',
      'x\ufffd',
      'x\ufffd\ufffdx',
      'x\\u0000x',
      'x\\ufffdx',
      'x\\\0x',
      'x\ud83d\ude00x',
      'x?x',
      ['x\ufffdx'],
      null,
      0,
    ];
    const hashes = [
      stored,
      ...different.map((name) => hashAgentInput({ name })),
      hashAgentInput({ 'x\ufffdx': 'name' }),
      hashAgentInput({}),
    ];
    expect(new Set(hashes).size).toBe(hashes.length);
  });
});

describe('recordAgentApproval', () => {
  it('records an Allow on a write card, with the card madison-agentd holds and who clicked', async () => {
    expect(await approve()).toEqual({ workspaceId: 'zernio', sessionId: SESSION_ID, toolUseId: 'toolu_1' });
    expect(h.getAgentOpenRequests).toHaveBeenCalledWith({ sessionId: SESSION_ID });
    expect(h.rows).toEqual([
      {
        workspaceId: 'zernio',
        sessionId: SESSION_ID,
        toolUseId: 'toolu_1',
        toolName: 'edit_routine',
        inputHash: hashAgentInput(input),
        approvedBy: 'ana@example.com',
        approvedAt: NOW,
        usedAt: null,
      },
    ]);
    expect(h.info).toHaveBeenCalledWith(
      '[madison/agent-actions] approved',
      expect.objectContaining({ tool: 'edit_routine', approvedBy: 'ana@example.com' }),
    );
  });
  it('records nothing for another card: another tool, a read, a question, or one that is not open', async () => {
    h.getAgentOpenRequests.mockResolvedValue([
      card({ requestId: 'bash', toolName: 'Bash' }),
      card({ requestId: 'read', toolName: 'mcp__madison__list_routines' }),
      { requestId: 'q', kind: 'question', toolUseId: 'toolu_2' },
    ]);
    for (const requestId of ['bash', 'read', 'q', 'gone']) expect(await approve(requestId)).toBeNull();
    expect(h.rows).toEqual([]);
  });
  it("a second click on the same card records nothing new, so its failure cannot withdraw the first click's approval", async () => {
    expect(await approve()).not.toBeNull();
    expect(await approve()).toBeNull();
    expect(h.rows).toHaveLength(1);
  });
  it('refuses with 409, and records nothing, when the card madison-agentd holds is not the one staff saw', async () => {
    for (const shownInput of [{ ...input, enabled: true }, undefined]) {
      const error = await recordAgentApproval({
        workspaceId: 'zernio',
        sessionId: SESSION_ID,
        requestId: 'r1',
        approvedBy: 'ana@example.com',
        shownInput,
        now: NOW,
      }).then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).status).toBe(409);
    }
    expect(h.rows).toEqual([]);
  });
  it('a Deny, or an Allow that never reached madison-agentd, withdraws the unused approval; a used one stays', async () => {
    const recorded = (await approve())!;
    await withdrawAgentApprovalForRequest({ workspaceId: 'zernio', sessionId: SESSION_ID, requestId: 'r1' });
    expect(await refusal(claim())).toMatch(/No staff member approved/);
    await approve();
    await withdrawAgentApproval(recorded);
    expect(h.rows).toEqual([]);
    await approve();
    await claim();
    await withdrawAgentApproval(recorded);
    expect(h.rows).toHaveLength(1);
  });
});

describe('claimAgentApproval', () => {
  it('without an approval, the write is refused', async () => {
    expect(await refusal(claim())).toMatch(/No staff member approved this edit_routine call/);
  });
  it('with one, the write runs once and names who approved; the same approval again is refused', async () => {
    await approve();
    expect(await claim()).toBe('ana@example.com');
    expect(await refusal(claim())).toMatch(/already used/);
  });
  it('a card that comes from the database, with a sign replaced, still matches the call', async () => {
    h.getAgentOpenRequests.mockResolvedValue([card({ input: { ...input, name: 'Sold \ud83d' } })]);
    await approve('r1', { ...input, name: 'Sold \ufffd' });
    expect(await claim({ input: { ...input, name: 'Sold \ufffd' } })).toBe('ana@example.com');
  });
  it('refuses a call whose input or tool changed after the approval', async () => {
    await approve();
    expect(await refusal(claim({ input: { ...input, enabled: true } }))).toMatch(/not the one staff approved/);
    expect(await refusal(claim({ tool: 'edit_alert' }))).toMatch(/not the one staff approved/);
    expect(h.rows[0]!.usedAt).toBeNull();
  });
  it('refuses an approval for another tool call, a call with no id, and an old approval', async () => {
    await approve();
    expect(await refusal(claim({ toolUseId: 'toolu_other' }))).toMatch(/No staff member approved/);
    expect(await refusal(claim({ toolUseId: undefined }))).toMatch(/names no tool call/);
    expect(await refusal(claim({ now: new Date(NOW.getTime() + AGENT_APPROVAL_TTL_MS + 1) }))).toMatch(/older than 15 minutes/);
  });
});

describe('useAgentApproval (SQL)', () => {
  it('marks it used in one statement, only when unused, recent and for the same tool and input', async () => {
    const statements: { text: string; values: unknown[] }[] = [];
    const client = {
      query: async (statement: { text: string; values?: unknown[] } | string, params?: unknown[]) => {
        const text = typeof statement === 'string' ? statement : statement.text;
        statements.push({
          text: text.toLowerCase().replace(/\s+/g, ' '),
          values: (typeof statement === 'string' ? undefined : statement.values) ?? params ?? [],
        });
        return { rows: [], rowCount: 0, fields: [] };
      },
    };
    const db = drizzle(client as unknown as Client, { casing: 'snake_case' });
    const { useAgentApproval: realUse } = await vi.importActual<{ useAgentApproval: typeof useAgentApproval }>(
      '../repositories/agent-approvals.repository',
    );
    expect(
      await realUse(db, {
        workspaceId: 'zernio',
        sessionId: SESSION_ID,
        toolUseId: 'toolu_1',
        toolName: 'edit_routine',
        inputHash: 'h',
        approvedAfter: NOW,
        now: NOW,
      }),
    ).toBeNull();
    expect(statements).toHaveLength(1);
    expect(statements[0]!.text).toMatch(/^update "madison_agent_approvals" set "used_at" = \$1, "updated_at" = \$2 where/);
    expect(statements[0]!.text).toContain('"madison_agent_approvals"."used_at" is null');
    expect(statements[0]!.text).toContain('"madison_agent_approvals"."approved_at" > $');
    expect(statements[0]!.values).toEqual(expect.arrayContaining(['zernio', SESSION_ID, 'toolu_1', 'edit_routine', 'h']));
  });
});
