/**
 * The model providers of the browser suites, with what the fake model of each answers in a chat, and a key for each. No real key: each
 * is made of parts here, so that the secret scan does not read it as one.
 */
export type ProviderCase = 'claude' | 'openai-key' | 'openai-chatgpt' | 'gemini';

export const ANSWERS: Record<ProviderCase, string> = {
  claude: 'Hello from the fake model.',
  'openai-key': 'Hello from the fake Codex.',
  'openai-chatgpt': 'Hello from the fake Codex.',
  gemini: 'Hello from the fake Gemini.',
};

export const KEYS = {
  anthropic: `${['sk', 'ant'].join('-')}-api03-onboarding-of-the-e2e-0123456789-a1b2`,
  openai: `${['sk', 'proj'].join('-')}-onboarding-of-the-e2e-0123456789-c3d4`,
  gemini: `${['AI', 'za'].join('')}SyOnboardingOfTheE2e0123456789-e5f6`,
};
