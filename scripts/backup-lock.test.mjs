import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const LIB = resolve(import.meta.dirname, 'backup-lib.sh');

/** The lock of scripts/backup and scripts/restore, in a folder of its own. */
function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'madison-lock-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lock = () => spawnSync('bash', ['-c', `. "$0"; root=$PWD; lock; echo locked`, LIB], { cwd: dir, encoding: 'utf8' });
  return { dir, lock };
}

test('one backup or restore at a time', (t) => {
  const { dir, lock } = folder(t);
  assert.equal(lock().stdout, 'locked\n');
  assert.ok(existsSync(join(dir, 'backups/.running')));
  const second = lock();
  assert.deepEqual([second.status, second.stdout], [1, '']);
});

test('after one that was cut off, the next says what to delete and how Madison comes back', (t) => {
  const { dir, lock } = folder(t);
  mkdirSync(join(dir, 'backups/.running'), { recursive: true });
  const cut = lock();
  assert.equal(cut.status, 1);
  assert.match(cut.stderr, /was cut off: delete \S+\/backups\/\.running and start Madison: docker compose up -d --wait$/m);
  // Its data is partly old and partly new: a start is no way on.
  mkdirSync(join(dir, 'backups/.half-way'));
  const half = lock();
  assert.equal(half.status, 1);
  assert.match(half.stderr, /\/backups\/\.running and run the restore again with the same file\.$/m);
  assert.doesNotMatch(half.stderr, /docker compose up/);
});
