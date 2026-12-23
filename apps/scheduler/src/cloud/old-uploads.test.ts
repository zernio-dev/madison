import { expect, it, vi } from 'vitest';
import { FakeR2 } from '@madison/core/madison/brain/store/__tests__/fake-r2';
import { removeOldUploads } from './old-uploads';

const NOW = new Date('2026-12-22T04:00:00Z');
const HOUR = 60 * 60_000;
const id = (n: number) => String(n).padStart(40, '0');

async function bucketOf(ages: Record<string, number>): Promise<FakeR2> {
  const bucket = new FakeR2();
  for (const [key, hours] of Object.entries(ages)) {
    await bucket.put(key, 'x');
    bucket.objects.get(key)!.uploaded = new Date(NOW.getTime() - hours * HOUR);
  }
  return bucket;
}
const portsOf = (bucket: Pick<FakeR2, 'list' | 'delete'>, ids: string[]) => ({
  listIds: async () => ids,
  bucket,
  logger: { info: vi.fn(), warn: vi.fn() },
});

it('deletes only the uploads of imports that are older than a day', async () => {
  const stays = {
    [`ws/w1/brain-upload/${id(2)}`]: 23,
    // As old as the upload that goes, and everything else that a workspace has.
    'ws/w1/brain/CLAUDE.md': 900,
    [`ws/w1/brain/brain-upload/${id(1)}`]: 900,
    [`ws/w1/brain-undo/${id(1)}`]: 900,
    [`ws/w1/brain-upload-2/${id(1)}`]: 900,
    'ws/w1/brain-upload/a-name-of-another-form': 900,
    [`ws/w1/brain-upload/${id(1)}/more`]: 900,
    [`ws/w1/chat-homes/${id(1)}`]: 900,
    [`ws/w10/brain-upload/${id(1)}`]: 900,
    [`other/w1/brain-upload/${id(1)}`]: 900,
  };
  const bucket = await bucketOf({ ...stays, [`ws/w1/brain-upload/${id(1)}`]: 25, [`ws/w2/brain-upload/${id(3)}`]: 900 });
  const ports = portsOf(bucket, ['w1', 'w2']);
  await removeOldUploads(ports, NOW);
  expect([...bucket.objects.keys()].sort()).toEqual(Object.keys(stays).sort());
  expect(ports.logger.info).toHaveBeenCalledExactlyOnceWith(expect.any(String), { removed: 2 });
  expect(ports.logger.warn).not.toHaveBeenCalled();
});

it('goes on after a workspace that fails, says so, and never throws', async () => {
  const bucket = await bucketOf({ [`ws/w1/brain-upload/${id(1)}`]: 25, [`ws/w2/brain-upload/${id(2)}`]: 25 });
  bucket.beforeDelete = (key) => {
    if (key.startsWith('ws/w1/')) throw new Error('no answer');
  };
  const ports = portsOf(bucket, ['w1', 'w2']);
  await removeOldUploads(ports, NOW);
  expect([...bucket.objects.keys()]).toEqual([`ws/w1/brain-upload/${id(1)}`]);
  expect(ports.logger.warn).toHaveBeenCalledExactlyOnceWith(expect.any(String), { failed: 1 });
  const listIds = () => Promise.reject(new Error('no database'));
  await expect(removeOldUploads({ ...ports, listIds }, NOW)).resolves.toBeUndefined();
});

it('starts no other workspace after its time', async () => {
  const bucket = await bucketOf({});
  const list = vi.spyOn(bucket, 'list');
  let at = 0;
  await removeOldUploads(portsOf(bucket, ['w1', 'w2', 'w3']), NOW, () => (at += 40_000));
  expect(list).toHaveBeenCalledTimes(1);
});
