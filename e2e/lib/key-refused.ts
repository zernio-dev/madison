/**
 * What the chat says when the provider refuses the workspace's key (`key` of packages/errors/src/model-error.ts), to an owner and to a
 * member. A sandbox that does not start, a brain that is not mounted and Madison's own refusals have other sentences. The model gateway's
 * own refusal, such as for a wrong gateway token, says "Madison cannot reach Anthropic now".
 */
export const KEY_REFUSED = /Anthropic refused (?:your key|the key that Madison uses)/;
export const GEMINI_KEY_REFUSED = /Google refused (?:your key|the key that Madison uses)/;
export const OPENAI_KEY_REFUSED = /OpenAI refused (?:your key|the key that Madison uses)/;
