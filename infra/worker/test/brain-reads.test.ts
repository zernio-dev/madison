import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BRAIN_READS_BLOCK, BrainReadBlocks, brainReadUnits, workspaceOfMount } from '../src/brain-reads.ts';

test('a read of one object is one unit, and every request with a query counts as a list', () => {
  assert.equal(brainReadUnits('http://s3.internal/brain/ws/acme/brain/knowledge/a.md'), 1);
  assert.equal(brainReadUnits('http://s3.internal/brain/?list-type=2&prefix=ws/acme/brain/'), 12);
  assert.equal(brainReadUnits('http://s3.internal/brain?prefix=ws/acme/brain/'), 12);
  assert.equal(brainReadUnits('http://s3.internal/brain'), 12);
  assert.equal(brainReadUnits('http://s3.internal/brain/'), 12);
});

test("only the brain's own prefix names a workspace", () => {
  assert.equal(workspaceOfMount('ws/acme/brain/'), 'acme');
  assert.equal(workspaceOfMount('ws/acme/brain'), 'acme');
  for (const other of [undefined, '', 'ws/acme/sessions/', 'ws/acme/brain/x/', 'ws/a/b/brain/'])
    assert.equal(workspaceOfMount(other), null);
});

test('the gateway asks the object once a block, keeps the workspaces apart, and never lets more go than the objects gave', async () => {
  const blocks = new BrainReadBlocks();
  const budget: Record<string, number> = { a: 500, b: 200 };
  let asked = 0;
  const ask = (id: string) => async (units: number) => {
    asked += 1;
    await Promise.resolve();
    const given = Math.min(units, budget[id]!);
    budget[id]! -= given;
    return given;
  };
  for (let i = 0; i < BRAIN_READS_BLOCK; i++) assert.equal(await blocks.take('a', 1, ask('a')), true);
  assert.equal(asked, 1);
  // Many at once: each may ask, but the units that pass are those that the object gave.
  const passed = (await Promise.all(Array.from({ length: 400 }, () => blocks.take('a', 1, ask('a'))))).filter(Boolean).length;
  assert.equal(passed, 300);
  assert.equal(await blocks.take('a', 1, ask('a')), false);
  assert.equal(await blocks.take('b', 12, ask('b')), true);
});
