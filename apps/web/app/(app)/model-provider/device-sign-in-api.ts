'use client';

import type { CodexDeviceSignIn } from '@madison/core/madison/providers/agent-provider';

import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { timedFetch } from '@/libs/timed-fetch';
import type { ModelStatus } from '@/libs/setup/model-status';

import { readError } from '../paged-list';

const DEVICE_API = '/api/setup/model/codex-login/device';

/** `signIn` is null from an agent service that does not offer the button; `model` comes once Codex is signed in. */
export type DeviceAnswer = { signIn: CodexDeviceSignIn | null; model?: ModelStatus };

async function call(method: 'GET' | 'POST', url: string, failed: string): Promise<DeviceAnswer> {
  const response = await timedFetch(url, { method, cache: 'no-store' });
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error(await readError(response, failed));
  return (await response.json()) as DeviceAnswer;
}

export const readDeviceSignIn = () => call('GET', DEVICE_API, 'Madison could not read the login. Try again.');
export const startDeviceSignIn = () => call('POST', DEVICE_API, 'Madison could not start the login. Try again.');
export const cancelDeviceSignIn = () => call('POST', `${DEVICE_API}/cancel`, 'Madison could not stop the login. Try again.');
