/**
 * For tests: one temporary folder of this process, removed when the process ends, also after a failed test. Every temporary file goes in
 * it (`TMPDIR`), those of the product code and of child programs too: /tmp can be memory, and thousands of test runs filled it.
 *
 *   import '../../../scripts/checks/test-temp.mjs'   // in a node:test file, before the test makes a folder
 *
 * Vitest has its own form: packages/core/test-temp.ts.
 *
 * Only the folder that it made itself is removed. A process that is killed leaves its folder.
 */
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const KEY = Symbol.for('madison.test-temp');

if (!globalThis[KEY]) {
  const folder = mkdtempSync(join(tmpdir(), 'madison-test-'));
  globalThis[KEY] = folder;
  // As /tmp itself: a test that runs a program as another user reaches its own folder through it.
  chmodSync(folder, 0o711);
  process.env.TMPDIR = folder;
  process.on('exit', () => {
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // A file that this user may not remove: the test's result stands.
    }
  });
}
