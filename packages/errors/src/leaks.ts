/** For tests: the list of private patterns, and made-up private values to look for. */
export { leaksIn } from './leak-patterns.ts';

/** Made-up private values, one of each kind that an error can carry. In parts, so that no scanner takes them for real ones. */
export const FAKE_SECRETS = {
  providerKey: ['sk', 'ant', 'api03', 'FAKE0FAKE0FAKE0FAKE0FAKE0'].join('-'),
  zernioKey: ['sk', 'f4ce'.repeat(16)].join('_'),
  bearer: ['Bearer', `${'FAKE'.repeat(6)}0123456789`].join(' '),
  email: ['someone.else', 'other-company.example'].join('@'),
  host: 'http://gateway.fake-madison.internal:8787/v1/messages',
  database: ['postgres:/', '/fake-user:fake-pass', '@10.0.0.7:5432/fake'].join(''),
  path: '/app/apps/server/src/agent.ts',
  sql: 'Failed query: select "id", "user_email" from "madison_chat_sessions" where "workspace_id" = $1',
  workspace: 'ws_fake_other_workspace_0001',
  stack: 'Error: fake\n    at runTurn (/app/apps/server/src/agent.ts:1077:13)',
} as const;

/** The body of a refusal as a model provider sends it, full of the made-up private values. */
export const fakeProviderError = (type = 'authentication_error') =>
  JSON.stringify({ type: 'error', error: { type, message: Object.values(FAKE_SECRETS).join(' | ') }, request_id: 'req_fake_0001' });

/** Which of the made-up values are in `text`, by name. */
export const fakeSecretsIn = (text: string): string[] =>
  Object.entries(FAKE_SECRETS).flatMap(([name, value]) => (text.includes(value) ? [name] : []));
