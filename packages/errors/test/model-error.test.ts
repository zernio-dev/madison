import { describe, expect, it } from 'vitest';
import { modelErrorKind, modelErrorText, refusesOnlyContextManagement } from '../src/index.ts';
import { fakeProviderError, leaksIn } from '../src/leaks.ts';

describe('modelErrorKind', () => {
  // The texts as the CLIs give them: Claude Code, Codex and the Gemini CLI.
  it.each([
    ['API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}', 'key'],
    ['Invalid API key · Fix external API key', 'key'],
    ['unexpected status 401 Unauthorized: , url: http://host/t/x/openai/v1/responses', 'key'],
    ['API key not valid. Please pass a valid API key. {"code":400,"status":"INVALID_ARGUMENT","reasons":["API_KEY_INVALID"]}', 'key'],
    ['Claude Code has no working login. Log in to Claude, then try again (docs/user/claude-login.md).', 'key'],
    ['agent run failed: Codex is not signed in (docs/user/model-providers.md): sign it in again', 'key'],
    ['agent run failed: Codex is not logged in (docs/user/model-providers.md): log it in again', 'key'],
    ['agent run failed: the Gemini API refused the key (docs/user/model-providers.md): check it', 'key'],
    ['agent run failed: Madison has no API key for the chosen OpenAI-compatible endpoint. Type its key in Settings.', 'key'],
    ['agent run failed: Codex is set to an OpenAI API key, and there is none', 'key'],
    ['Credit balance is too low', 'credit'],
    ["You've hit your weekly limit · resets 3pm", 'credit'],
    ['Quota exceeded. Check your plan and billing details.', 'credit'],
    ['API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}', 'busy'],
    ['exceeded retry limit, last status: 429 Too Many Requests', 'busy'],
    ['API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', 'down'],
    ['API Error: Connection error.', 'down'],
    ['stream disconnected before completion', 'down'],
    ['Prompt is too long', 'too-long'],
    ['The model `gpt-x` does not exist or you do not have access to it.', 'model'],
    ['API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-x"}}', 'model'],
    ['API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"messages: bad"}}', 'other'],
    // A key for the whole organization: Anthropic wants a workspace named in each request.
    [
      'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header"}}',
      'key',
    ],
    // Madison's own network hook, for an address that is not the run's (infra/worker/src/outbound.ts).
    ["API Error: 421 Madison's sandbox reaches only the model gateway, Zernio and Madison's tools.", 'other'],
    ['API Error: 400 The requested features are not available for HIPAA-configured organizations: context_management.', 'feature'],
    ['error_max_turns', 'other'],
    ['', 'other'],
  ])('%s', (text, kind) => {
    expect(modelErrorKind({ text })).toBe(kind);
  });

  it('knows the refusal that a call without the one field of Claude Code gets past', () => {
    const refusal = (names: string) =>
      `API Error: 400 The requested features are not available for HIPAA-configured organizations: ${names}.`;
    expect(refusesOnlyContextManagement(refusal('context_management'))).toBe(true);
    for (const text of [
      refusal('code_execution'),
      refusal('context_management, code_execution'),
      'context_management: Extra inputs are not permitted',
      'The requested features are not available for another reason: context_management.',
      '',
    ])
      expect(refusesOnlyContextManagement(text), text).toBe(false);
  });

  it('takes the status and the type when the CLI gives them on their own', () => {
    expect(modelErrorKind({ status: 401 })).toBe('key');
    expect(modelErrorKind({ status: 503, text: 'whatever' })).toBe('down');
    expect(modelErrorKind({ type: 'rate_limit' })).toBe('busy');
    expect(modelErrorKind({ status: 429, type: 'insufficient_quota' })).toBe('credit');
  });
});

describe('modelErrorText', () => {
  const KINDS = ['key', 'credit', 'busy', 'down', 'too-long', 'model', 'feature', 'other'] as const;

  it('says in full sentences what to do, with nothing private, for each provider, kind and run', () => {
    for (const provider of ['claude', 'codex', 'gemini'] as const)
      for (const run of ['chat', 'job', 'draft'] as const)
        for (const kind of KINDS) {
          const text = modelErrorText({ provider, kind, run });
          expect(leaksIn(text), text).toEqual([]);
          expect(text).toMatch(/^[A-Z].*\.$/);
          expect(text).not.toMatch(/\b\d{3}\b/);
          if (run === 'draft') expect(text).not.toMatch(/message|chat/i);
        }
  });

  it('a body full of private values only picks a text', () => {
    expect(modelErrorKind({ text: `API Error: 401 ${fakeProviderError()}` })).toBe('key');
  });
  it('reads only the start of a very long text', () => {
    const start = performance.now();
    expect(modelErrorKind({ text: `rate limit ${'models/'.repeat(100_000)}` })).toBe('busy');
    expect(performance.now() - start).toBeLessThan(200);
  });
});
