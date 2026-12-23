// Which row of madison_secrets the hook reads for each CLI's model calls and for Zernio.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workspaceSecrets } from '../src/keys.ts';

test("each CLI's model calls use the workspace's key of that provider, and Zernio has a read of its own", async () => {
  const reads: string[] = [];
  const secrets = workspaceSecrets(
    async (workspaceId, name) => {
      reads.push(`${workspaceId}/${name}`);
      return name === 'gemini-api-key' ? null : `value-of-${name}`;
    },
    async (workspaceId) => `zernio-of-${workspaceId}`,
  );
  assert.equal(await secrets.modelKey('ws-1', 'claude'), 'value-of-anthropic-api-key');
  assert.equal(await secrets.modelKey('ws-1', 'codex'), 'value-of-openai-api-key');
  assert.equal(await secrets.modelKey('ws-2', 'gemini'), null);
  assert.equal(await secrets.zernioToken('ws-1'), 'zernio-of-ws-1');
  assert.deepEqual(reads, ['ws-1/anthropic-api-key', 'ws-1/openai-api-key', 'ws-2/gemini-api-key']);
});
