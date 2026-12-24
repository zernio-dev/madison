import type { SweepOrder } from '@madison/core/madison/services/sweep-queue';
import type { RulesOrder } from '@madison/core/madison/setup/rules-queue';
import { rulesMessageSchema, sweepMessageSchema } from './queue';
import { describe, expect, it, vi } from 'vitest';
import { bindingSweepQueue, consumeMessageBatch } from './bindings';

describe('the platform adapter', () => {
  it('sends each message as a JSON body, with its delay', async () => {
    const binding = { sendBatch: vi.fn(async () => ({})) };
    const message = { v: 1 as const, workspaceId: 'acme', customerId: '111', hour: '2026-12-21T06:00:00.000Z', kinds: ['hourly' as const] };
    await bindingSweepQueue(binding).sendBatch([{ message, delaySeconds: 14 }]);
    expect(binding.sendBatch).toHaveBeenCalledWith([{ body: message, contentType: 'json', delaySeconds: 14 }]);
  });

  it("acks a batch's messages one by one", async () => {
    const wrong = { id: 'm1', body: 'not a sweep', attempts: 1, ack: vi.fn(), retry: vi.fn() };
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), flush: vi.fn(async () => undefined) };
    const runtime = { env: {}, withDb: vi.fn(), createLogger: () => logger, waitUntil: vi.fn() };
    const deps = { runtime: runtime as never, workspaceDb: vi.fn(), resolve: vi.fn(), limiter: { check: vi.fn(), startSweep: vi.fn() } };
    expect(await consumeMessageBatch({ queue: 'madison-sweeps', messages: [wrong] }, deps)).toEqual(['dropped']);
    expect(wrong.ack).toHaveBeenCalled();
    expect(deps.resolve).not.toHaveBeenCalled();
  });
});

describe('an order of the web app (a check by hand)', () => {
  it('passes the check of a message: both write to one queue', () => {
    const order: SweepOrder = { v: 1, workspaceId: 'w1', customerId: '123', hour: '2026-12-21T14:00:00.000Z', kinds: ['hourly'] };
    expect(sweepMessageSchema.parse(order)).toEqual(order);
    const at = '2026-12-21T14:03:07.123Z';
    const rules: RulesOrder = {
      v: 1,
      make: 'rules',
      workspaceId: 'w1',
      customerId: 'act_1',
      at,
      picked: true,
      usualOn: null,
      isNew: true,
      check: false,
    };
    expect(rulesMessageSchema.parse(rules)).toEqual(rules);
    // Neither is taken for the other.
    expect([rulesMessageSchema.safeParse(order).success, sweepMessageSchema.safeParse(rules).success]).toEqual([false, false]);
  });
});
