import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/** What the Dockerfile copies from the checkout into an image. A file from another build stage (`--from=`) is not from there. */
const copied = read('Dockerfile')
  .replace(/\\\n/g, ' ')
  .split('\n')
  .filter((line) => /^(COPY|ADD) /.test(line) && !line.includes('--from='))
  .flatMap((line) =>
    line
      .split(/\s+/)
      .slice(1, -1)
      .filter((word) => !word.startsWith('--')),
  );

/** The files that start a workflow on a push to main. */
const paths = (workflow) => {
  const text = read(`.github/workflows/${workflow}.yml`);
  return [...text.slice(text.indexOf('\non:'), text.indexOf('\npermissions:')).matchAll(/^ {6}- "([^"]+)"$/gm)].map((match) => match[1]);
};
const starts = (list, file) => list.some((path) => (path.endsWith('/**') ? `${file}/`.startsWith(path.slice(0, -2)) : path === file));

// Only the images' own checks read them.
const TEXTS = ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md'];

test('a change of a file that is in an image starts the runs that test the images', () => {
  assert.ok(copied.includes('defaults') && copied.includes('.claude/settings.json') && copied.includes('apps/web'), copied.join(' '));
  for (const workflow of ['images', 'compose', 'e2e']) {
    const missing = copied.filter((file) => !starts(paths(workflow), file) && (workflow === 'images' || !TEXTS.includes(file)));
    assert.deepEqual(missing, [], workflow);
  }
});

test("a change of the agent's defaults or of its settings starts the backup run too", () => {
  for (const file of ['defaults', '.claude/settings.json']) assert.ok(starts(paths('backup'), file), file);
});
