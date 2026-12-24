// One short model call with no tools and no sandbox: the title of a new chat, and a rule from a person's words. The workspace object makes
// it through the outbound hook, as a CLI's call: the workspace's own key, the model gateway, and the workspace's tokens per day.

import { GEMINI_DEFAULT_MODEL } from '../../../apps/server/src/runtime/gemini-base.ts';
import type { GatewayProvider } from './config.ts';
import type { Provider } from './ports.ts';

/** `small`: the provider's small model, whatever model the chats use. */
export type SmallTurn = { instructions: string; text: string; small: boolean };

/** What a model may write, with the thinking that some do before their answer. */
const MAX_OUTPUT = 6_000;
const DEFAULT_MODEL: Record<Provider, { small: string; usual: string }> = {
  claude: { small: 'claude-haiku-5-5', usual: 'claude-sonnet-5-5' },
  codex: { small: 'gpt-5.2', usual: 'gpt-5.2' },
  gemini: { small: 'gemini-3.5-flash-lite', usual: GEMINI_DEFAULT_MODEL },
};

/** The call at the provider: its path under the hook's address of a run, and its body. */
export function smallTurnCall(
  provider: Provider,
  chosen: string | null,
  { instructions, text, small }: SmallTurn,
): { provider: GatewayProvider; path: string; body: Record<string, unknown> } {
  const model = (small ? null : chosen) ?? DEFAULT_MODEL[provider][small ? 'small' : 'usual'];
  if (provider === 'claude')
    return {
      provider: 'anthropic',
      path: '/v1/messages',
      body: { model, max_tokens: MAX_OUTPUT, system: instructions, messages: [{ role: 'user', content: text }] },
    };
  if (provider === 'codex')
    return {
      provider: 'openai',
      path: '/v1/responses',
      // Nothing of it is stored at the provider.
      body: { model, instructions, input: text, max_output_tokens: MAX_OUTPUT, reasoning: { effort: 'low' }, store: false },
    };
  return {
    provider: 'google-ai-studio',
    path: `/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    body: {
      systemInstruction: { parts: [{ text: instructions }] },
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: { maxOutputTokens: MAX_OUTPUT },
    },
  };
}

const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((v) => typeof v === 'object' && v !== null) : [];
const record = (value: unknown): Record<string, unknown> => records([value])[0] ?? {};

/** The text of the provider's answer; empty when it has none. */
export function smallTurnText(provider: Provider, answer: unknown): string {
  const body = record(answer);
  const parts =
    provider === 'claude'
      ? records(body.content).filter((part) => part.type === 'text')
      : provider === 'codex'
        ? records(body.output)
            .filter((item) => item.type === 'message')
            .flatMap((item) => records(item.content))
            .filter((part) => part.type === 'output_text')
        : records(record(records(body.candidates)[0]?.content).parts).filter((part) => part.thought !== true);
  return parts.map((part) => (typeof part.text === 'string' ? part.text : '')).join('');
}
