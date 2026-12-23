import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, type Page } from '@playwright/test';

import { CONTINUE, storyStep } from './flow';
import type { ProviderCase } from './provider-keys';
import { compose, ROOT, sql } from './stack';

export { ANSWERS, KEYS, type ProviderCase } from './provider-keys';

/** The whole onboarding for each model provider (tests/14-onboarding-providers.spec.ts): its name on the page (PROVIDER_LABELS of packages/core). */
export const LABELS: Record<ProviderCase, 'Claude' | 'OpenAI' | 'Gemini'> = {
  claude: 'Claude',
  'openai-key': 'OpenAI',
  'openai-chatgpt': 'OpenAI',
  gemini: 'Gemini',
};

/** What the fake `codex login --device-auth` prints (.github/fake-model/codex). */
export const DEVICE_LINK = 'https://auth.openai.com/codex/device';
export const DEVICE_CODE = 'FAKE-C0DE7';

const ENV = join(ROOT, '.env');
const LOGIN_LINE = /^CLAUDE_CODE_OAUTH_TOKEN=.*\n/m;
const SETUP_TOKEN_LINE = /^MADISON_SETUP_TOKEN=.*\n/m;

/** .env as it is, and a way back to it. */
export function keepEnv(): () => void {
  const before = readFileSync(ENV, 'utf8');
  return () => writeFileSync(ENV, before);
}

/** What `scripts/setup --web` leaves: no Claude login in .env. The caller starts the services again (`waitHealthy`). */
export function withoutClaudeLogin(): void {
  writeFileSync(ENV, readFileSync(ENV, 'utf8').replace(LOGIN_LINE, ''));
}

/** The provider's setting in .env (MADISON_PROVIDER), as `scripts/setup --provider` and the CLI's `--provider` write it. */
export const PROVIDER_SETTING: Record<ProviderCase, 'claude' | 'codex' | 'gemini'> = {
  claude: 'claude',
  'openai-key': 'codex',
  'openai-chatgpt': 'codex',
  gemini: 'gemini',
};

/**
 * The install chose this provider: the agent runs it, and the page reads the choice from the agent and cannot change it. Claude is
 * the default, with no line: then the page chooses. The caller starts the services again.
 */
export function withProvider(provider: ProviderCase): void {
  const setting = PROVIDER_SETTING[provider];
  const env = readFileSync(ENV, 'utf8').replace(/^MADISON_PROVIDER=.*\n/m, '');
  writeFileSync(ENV, setting === 'claude' ? env : `${env}MADISON_PROVIDER=${setting}\n`);
}

/**
 * The token that `scripts/setup --web` writes in .env when it kept the data of an earlier Madison: the page then asks whether to keep
 * it (apps/web/libs/setup/earlier-data.ts). The caller starts the services again.
 */
export function withEarlierDataToken(): void {
  const token = Array.from({ length: 64 }, (_, n) => '0123456789abcdef'[(n * 7 + 3) % 16]).join('');
  writeFileSync(ENV, `${readFileSync(ENV, 'utf8').replace(SETUP_TOKEN_LINE, '')}MADISON_SETUP_TOKEN=${token}\n`);
}

/** Codex's ChatGPT login is in the agent's data volume, which `freshMadison` keeps: the fake forgets it. */
export function signCodexOut(): void {
  compose(
    'exec',
    '-T',
    'agent',
    'sh',
    '-c',
    'CODEX_HOME="${DATA_DIR:-$HOME/.local/share/madison-agentd}/codex" /opt/fake-model/codex logout',
  );
}

/** A button of the step of the story that the page shows: it must open (no gate that never opens), then it is pressed. */
export async function press(page: Page, number: number, name: 'Continue' | 'Skip' | 'Back'): Promise<void> {
  const button = storyStep(page, number).getByRole('button', { name: name === 'Continue' ? CONTINUE : name, exact: true });
  await expect(button, `Step ${number}: ${name} stays closed`).toBeEnabled({ timeout: 120_000 });
  await button.click();
}

/** The newest review that a person asked for (the Review button of a problem): its status. */
export const lastRequestedJob = () =>
  sql("select status from madison_agent_jobs where reason = 'requested' order by requested_at desc limit 1");

/** Text that sends a person to Claude while another provider is chosen. "Claude (default)" of the provider picker is fine. */
export const NAMES_CLAUDE =
  /(log|sign) in to claude|claude login|thinks with claude|needs a claude|claude code is not|claude is not (logged|signed)/i;
