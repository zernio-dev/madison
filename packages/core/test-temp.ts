/**
 * The Vitest form of scripts/checks/test-temp.mjs, a setup file of the apps and this package: each test file has one temporary folder, where all
 * its temporary files go (`TMPDIR`), and it is removed after the file, also when a test failed. (A Vitest worker does not end by itself, so
 * the end of the process is no place for it.) Only the folder that it made itself is removed.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';

const before = process.env.TMPDIR;
const folder = mkdtempSync(join(tmpdir(), 'madison-test-'));
process.env.TMPDIR = folder;

// Registered before every hook of the test file, so it runs after them.
afterAll(() => {
  if (before === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = before;
  rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
});
