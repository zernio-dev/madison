import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainStoragePath } from '../src/storage-path.ts';

const at = (path: string) => plainStoragePath(`https://mount.internal${path}`);

test("the brain mount's own requests pass", () => {
  for (const path of [
    '/brain',
    '/brain/?list-type=2&prefix=ws%2Fa%2Fbrain%2F&delimiter=%2F',
    '/brain/ws/a/brain/',
    '/brain/ws/a/brain/knowledge/My%20notes..md',
    '/brain/ws/a/brain/knowledge/a...b/%C3%A9t%C3%A9.md',
    '/brain/ws%2Fa%2Fbrain%2Fknowledge%2Fx.md',
  ])
    assert.equal(at(path), true, path);
});

test('a key that points out of its folder is refused, in each way to write it', () => {
  for (const path of [
    '/brain/ws/a/brain/%2F..%2F..%2Fb/brain/x.md',
    '/brain/ws/a/brain/..%2F..%2Fb%2Fbrain%2Fx.md',
    '/brain/ws/a/brain/%2e%2e%2F%2e%2e%2Fb/x.md',
    '/brain/ws/a/brain/.%2Fx.md',
    '/brain/ws/a/brain/..%5C..%5Cb',
    '/brain/ws/a/brain/%E0%A4%A',
  ])
    assert.equal(at(path), false, path);
});
