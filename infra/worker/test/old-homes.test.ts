// The HOME that all chats shared before (`ws/<id>/sessions/`) is deleted by the switch alone. Off, no path of the code touches it.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import './long-timers.ts';
import { listHomes } from '../src/home-copies.ts';
import { deleteOldHomes, deletesOldHomes } from '../src/old-homes.ts';
import { claudeLines, fakeSql, harness, type Program, WS } from './fakes.ts';

const DAY = 24 * 60 * 60 * 1000;
const NOT_ON = [undefined, '', 'off', 'On', 'ON', 'on ', ' on', 'true', '1', 'yes', 'own'];
const uuid = (n: number) => `0f6a2c1e-77b1-4c1a-9d3e-${String(n).padStart(12, '0')}`;

/** The bucket, with old files of this workspace and of another one. `asked`: each prefix that was listed. */
function storage(old = 3) {
  const files = new Map<string, { size: number; name?: string }>();
  for (let i = 0; i < old; i++) files.set(`ws/${WS}/sessions/${uuid(i)}.tar.zst`, { size: 10 });
  files.set(`ws/${WS}-2/sessions/${uuid(0)}.tar.zst`, { size: 10 });
  const asked: string[] = [];
  const bucket = {
    list: async ({ prefix, limit = 1000 }: { prefix: string; limit?: number }) => {
      asked.push(prefix);
      const found = [...files].filter(([key]) => key.startsWith(prefix));
      const objects = found.slice(0, limit).map(([key, { size, name }]) => ({
        key,
        size,
        uploaded: new Date(0),
        ...(name ? { customMetadata: { name } } : {}),
      }));
      return { objects, truncated: false };
    },
    delete: async (keys: string[]) => keys.forEach((key) => files.delete(key)),
  };
  const oldFiles = () => [...files.keys()].filter((key) => key.includes('/sessions/')).toSorted();
  return { files, asked, bucket, oldFiles };
}

const says =
  (session: string): Program =>
  async ({ out }) => {
    for (const line of claudeLines(session, 'Hello')) out(line);
    return 0;
  };

test('off deletes no old copy: not at the first start, in a turn, at a limit, by the alarm, the daily step, or the purge of a chat', async () => {
  const { files, asked, bucket, oldFiles } = storage();
  const before = oldFiles();
  const sql = fakeSql();
  // As the older version left it: one shared copy, and a chat in it.
  const earlier = harness({ deps: { sql } });
  earlier.container.programs = [says('old-session')];
  assert.equal(await earlier.send('chat-1', 'Hi'), null);
  await earlier.settle();
  const record = { id: uuid(0), dir: '/home/agent', size: 10, sha256: 'x', format: 'tar+zstd/1' };
  sql.exec("INSERT INTO meta (key, value) VALUES ('home_backup', ?)", JSON.stringify(record));
  sql.exec("UPDATE chats SET cli_session = 'old-session'");
  sql.exec('DELETE FROM homes');

  let n = 100;
  const h = harness({
    deps: { sql, homesMaxMb: 1, randomUUID: () => crypto.randomUUID(), randomHex: () => crypto.randomUUID().replaceAll('-', '').repeat(2) },
  });
  h.backups.backup = async ({ name }) => {
    const copy = { id: uuid(n++), dir: '/home/agent', size: 400_000, sha256: 'x', format: 'tar+zstd/1' };
    files.set(`ws/${WS}/chat-homes/${copy.id}.tar.zst`, { size: copy.size, ...(name ? { name } : {}) });
    return copy;
  };
  // Stricter than the storage: an id of an old copy on the list of deletes would take the old file.
  h.backups.delete = async ({ id }) => {
    for (const key of [...files.keys()]) if (key.startsWith(`ws/${WS}/`) && key.includes(id)) files.delete(key);
  };
  h.backups.list = () => listHomes(bucket, WS);
  h.container.programs = Array.from({ length: 5 }, (_, i) => says(`sess-${i}`));
  const send = async (chatId: string) => {
    const message = { chatId, messageId: crypto.randomUUID(), text: 'Go on', userEmail: 'staff@example.com' };
    assert.equal((await h.workspace.sendMessage(message)).ok, true);
    await h.settle();
  };
  assert.equal(sql.exec('SELECT record FROM shared_homes').toArray().length, 1, 'the old copy was put aside');
  // Twice in a chat: the newer copy replaces its own older one. Then three chats are over the workspace's limit.
  for (const chatId of ['chat-1', 'chat-1', 'chat-2', 'chat-3', 'chat-1']) await send(chatId);
  const own = () => [...files.keys()].filter((key) => key.includes('/chat-homes/')).length;
  assert.ok(own() > 0);
  for (const value of NOT_ON) {
    h.clock.now += DAY;
    await h.workspace.alarm();
    await h.settle();
    await h.workspace.savedHomes();
    assert.deepEqual(await deleteOldHomes(bucket, WS, deletesOldHomes(value)), { on: false, deleted: 0, done: false });
  }
  for (const chatId of ['chat-1', 'chat-2', 'chat-3']) assert.deepEqual(await h.workspace.purgeChat(chatId), { ok: true });
  await h.settle();
  assert.equal(own(), 0, 'the chats own copies went with them');
  assert.deepEqual(oldFiles(), before);
  assert.ok(!asked.some((prefix) => prefix.includes('/sessions/')), 'the old files are not even listed');
  assert.equal(sql.exec('SELECT record FROM shared_homes').toArray().length, 1, 'the record is kept');
});

test('the switch is off when it is missing, empty or typed another way, and in the settings of the Worker', () => {
  for (const value of NOT_ON) assert.equal(deletesOldHomes(value), false, String(value));
  assert.equal(deletesOldHomes('on'), true);
  const settings = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  assert.deepEqual(settings.match(/"DELETE_OLD_SHARED_HOMES": "[^"]*"/g), ['"DELETE_OLD_SHARED_HOMES": "off"']);
});

test('on: only the old files of this workspace go, and off again stops the rest', async () => {
  const { files, bucket, oldFiles } = storage(12_000);
  files.set(`ws/${WS}/chat-homes/${uuid(1)}.tar.zst`, { size: 1, name: 'chat-1' });
  files.set(`ws/${WS}/brain/CLAUDE.md`, { size: 1 });
  assert.deepEqual(await deleteOldHomes(bucket, WS, true), { on: true, deleted: 10_000, done: false });
  const left = oldFiles();
  assert.equal(left.length, 2001);
  await deleteOldHomes(bucket, WS, false);
  assert.deepEqual(oldFiles(), left);
  assert.deepEqual(await deleteOldHomes(bucket, WS, true), { on: true, deleted: 2000, done: true });
  assert.deepEqual(
    [...files.keys()].toSorted(),
    [`ws/${WS}-2/sessions/${uuid(0)}.tar.zst`, `ws/${WS}/brain/CLAUDE.md`, `ws/${WS}/chat-homes/${uuid(1)}.tar.zst`].toSorted(),
  );
});
