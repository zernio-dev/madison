import { isBuildChat } from './build-chat';

/**
 * The routes that change something and stay open during the set-up, by their label (`withApiErrors`). Every other one answers 409 until the
 * set-up of the workspace is finished: a new route that is not here is closed. app/api/__tests__/setup-first.test.ts walks them all.
 */
const OPEN_DURING_SETUP: ReadonlySet<string> = new Set([
  // The steps, their end, and what the first step asks.
  'setup/story',
  'setup/done',
  'setup/workspace',
  'setup/earlier-data',
  'setup/zernio-key',
  'setup/connect',
  'setup/ad-accounts/choose',
  'setup/ad-accounts/forget',
  // The model and its login, self-hosted and in the cloud.
  'setup/model',
  'setup/model/keys',
  'setup/model/openrouter',
  'setup/model/openrouter/sign-in',
  'setup/model/codex-login',
  'setup/model/codex-login/device/start',
  'setup/model/codex-login/device/cancel',
  'claude-login/check',
  'claude-login/api-key',
  'claude-login/sign-in/start',
  'claude-login/sign-in/cancel',
  'settings/keys',
  'settings/model',
  // The brain.
  'setup/brain',
  'setup/brain/again',
  'brain/import',
  // The starter alerts, and "New rule" under them.
  'rules/suggestions/decide',
  'rules/draft',
  'rules/create',
  // What only takes a right away or stops something. Each route checks the person itself.
  'workspace/members/level',
  'workspace/members/remove',
  'workspace/invites/cancel',
  'rules/stop-automatic',
]);

/** The routes of one chat, open for the chat that builds the brain only: its messages, its questions, Stop, and Publish. */
const OPEN_FOR_THE_BUILD: ReadonlySet<string> = new Set([
  'chat/messages',
  'chat/respond',
  'chat/interrupt',
  'chat/staged',
  'chat/mode',
  'chat/session-model',
  'chat/rewind',
]);

export async function opensDuringSetup(label: string, args: readonly unknown[]): Promise<boolean> {
  if (OPEN_DURING_SETUP.has(label)) return true;
  return OPEN_FOR_THE_BUILD.has(label) && isBuildChat(...(args as Parameters<typeof isBuildChat>));
}
