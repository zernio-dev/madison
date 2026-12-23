import { NextResponse } from 'next/server';

import { getDb } from '@madison/core/db';
import { changeAnthropicKey, claudeLoginInSettings, deleteAnthropicKey, readAnthropicKeyStatus } from '@madison/core/madison';

import { NO_STORE, readJsonBody, withApiErrors } from '@/libs/api/route';
import { requireSetupApi, requireSetupChange } from '@/libs/setup/require-setup-api';

export const maxDuration = 60;

/**
 * What the page may know of the Anthropic API key: whether one is stored, its last 4 characters, and whether a Claude login in
 * `.env` wins over it (`inSettings`). Never the key.
 */
async function statusOf() {
  const [key, inSettings] = await Promise.all([readAnthropicKeyStatus(getDb), claudeLoginInSettings()]);
  return { ...key, inSettings };
}

/** The stored key's state. Only the owner of a self-hosted Madison, signed in on this computer. */
export const GET = withApiErrors('claude-login/api-key', async () => {
  await requireSetupApi();
  return NextResponse.json({ key: await statusOf() }, { headers: NO_STORE });
});

/**
 * Checks the key that the owner pasted with Anthropic, stores it in place of the one before, and has the agent service ask for
 * it. No route sends the key back. A Claude login in `.env` wins, so then this refuses.
 */
export const PUT = withApiErrors('claude-login/api-key', async (request: Request) => {
  await requireSetupChange(request);
  const { canStore } = await readAnthropicKeyStatus(getDb);
  const { checked } = await changeAnthropicKey(getDb, await readJsonBody(request), { canStore });
  return NextResponse.json({ key: await statusOf(), checked }, { headers: NO_STORE });
});

/** Removes the stored key. A Claude login in `.env` stays: only the file changes it. */
export const DELETE = withApiErrors('claude-login/api-key', async (request: Request) => {
  await requireSetupChange(request);
  await deleteAnthropicKey(getDb);
  return NextResponse.json({ key: await statusOf() }, { headers: NO_STORE });
});
