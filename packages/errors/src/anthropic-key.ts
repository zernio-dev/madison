/**
 * Which typed text can be an Anthropic API key, and what a person reads when it cannot. The one rule: the web app, @madison/core and
 * the agent service import it. Three files cannot, and have a copy: `apps/cli/src/agent.mjs`, `scripts/setup` and `scripts/install.sh`
 * (`scripts/anthropic-key.test.mjs` runs them all on the same texts).
 *
 * There is no list of the kinds of key that are allowed: Anthropic adds kinds, and its own check (`GET /v1/models`) decides. Only two
 * are refused here, because they never work as a key that calls Claude: the token of `claude setup-token` (sk-ant-oat) and an Admin
 * API key (sk-ant-admin). 20 to 610 characters, only letters, digits, - and _: nothing else is safe in `.env` or in a header.
 */
export const ANTHROPIC_KEY_PATTERN = /^sk-ant-(?!oat|admin)[A-Za-z0-9_-]{13,603}$/;

export type AnthropicKeyProblem = 'subscription-token' | 'admin-key' | 'not-a-key';

/** Why `typed` is not an Anthropic API key. Null: it has the form of one. */
export function anthropicKeyProblem(typed: string): AnthropicKeyProblem | null {
  if (ANTHROPIC_KEY_PATTERN.test(typed)) return null;
  if (typed.startsWith('sk-ant-oat')) return 'subscription-token';
  if (typed.startsWith('sk-ant-admin')) return 'admin-key';
  return 'not-a-key';
}

/** The text for the person. It never repeats what they typed. A subscription token has another next step in the cloud. */
export function anthropicKeyProblemText(problem: AnthropicKeyProblem, { cloud }: { cloud: boolean }): string {
  switch (problem) {
    case 'subscription-token':
      return cloud
        ? 'This is the token of a Claude subscription, not an API key. A subscription login works only in a self-hosted Madison: paste an API key from the Anthropic Console.'
        : 'This is the token of a Claude subscription, not an API key. A subscription token goes in .env: run scripts/setup in a terminal.';
    case 'admin-key':
      return 'This is an Admin API key, which cannot call Claude. Make an API key in the Anthropic Console, under API keys, and paste that one.';
    case 'not-a-key':
      return 'This is not an Anthropic API key. It starts with sk-ant- and has no spaces.';
  }
}
