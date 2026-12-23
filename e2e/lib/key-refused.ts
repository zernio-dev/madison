/**
 * What the chat says when the provider refuses the workspace's key (`key` of packages/errors/src/model-error.ts). A sandbox that does not
 * start, a brain that is not mounted and Madison's own refusals have other sentences. The model gateway's own refusal, such as for a
 * wrong gateway token, says "Madison cannot reach the model right now".
 */
export const KEY_REFUSED = /Anthropic did not accept Madison's key/;
export const GEMINI_KEY_REFUSED = /Google did not accept Madison's key/;
export const OPENAI_KEY_REFUSED = /OpenAI did not accept Madison's key/;
