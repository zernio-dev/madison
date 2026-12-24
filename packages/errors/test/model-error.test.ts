import { describe, expect, it } from 'vitest';
import { modelErrorFix, modelErrorKind, modelErrorText, noKeyText, ownerText, refusesOnlyContextManagement } from '../src/index.ts';
import { fakeProviderError, leaksIn } from '../src/leaks.ts';

const QUOTA =
  'You exceeded your current quota, please check your plan and billing details. * Quota exceeded for metric: free_tier_requests,';

describe('modelErrorKind', () => {
  // The texts as the CLIs give them: Claude Code, Codex and the Gemini CLI.
  it.each([
    ['API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}', 'key'],
    ['Invalid API key · Fix external API key', 'key'],
    ['unexpected status 401 Unauthorized: , url: http://host/t/x/openai/v1/responses', 'key'],
    ['API key not valid. Please pass a valid API key. {"code":400,"status":"INVALID_ARGUMENT","reasons":["API_KEY_INVALID"]}', 'key'],
    ['Claude Code has no working login. Log in to Claude, then try again (docs/user/claude-login.md).', 'login'],
    ['agent run failed: Codex is not signed in (docs/user/model-providers.md): sign it in again', 'login'],
    ['agent run failed: Codex is not logged in (docs/user/model-providers.md): log it in again', 'login'],
    ['agent run failed: the Gemini API refused the key (docs/user/model-providers.md): check it', 'key'],
    ['agent run failed: Madison has no API key for the chosen OpenAI-compatible endpoint. Type its key in Settings.', 'no-key'],
    ['agent run failed: Codex is set to an OpenAI API key, and there is none', 'no-key'],
    ['API Error: 401 OAuth token has expired', 'login'],
    ['Credit balance is too low', 'credit'],
    ["You've hit your weekly limit · resets 3pm", 'plan'],
    ['Claude AI usage limit reached|1766500000', 'plan'],
    ["rate_limit You're out of extra usage · resets 3pm", 'plan'],
    ["rate_limit You've hit your team's shared budget", 'plan'],
    // A budget of the account, not a plan.
    ['You have reached your specified API usage limits.', 'limit'],
    ['API Error: 429 {"error":{"type":"insufficient_quota","code":"credit_balance_exhausted"}}', 'credit'],
    // Google's words for a key whose prepaid credit is used up: it names the billing page too.
    [
      '402 {"error":{"code":402,"message":"Your prepayment credits are depleted. Please go to AI Studio to manage your project and billing."}}',
      'credit',
    ],
    ['429 {"error":{"message":"Your prepayment credits are depleted.","status":"RESOURCE_EXHAUSTED"}}', 'credit'],
    ['402 {"error":{"message":"Please check your billing."}}', 'limit'],
    ['unexpected status 429', 'limit'],
    ['403 {"error":{"code":"unsupported_country_region_territory","message":"Country, region, or territory not supported"}}', 'place'],
    ['400 {"error":{"status":"FAILED_PRECONDITION","message":"User location is not supported for the API use."}}', 'place'],
    ['Quota exceeded. Check your plan and billing details.', 'limit'],
    ['API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}', 'busy'],
    ['exceeded retry limit, last status: 429 Too Many Requests', 'busy'],
    ['API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', 'overloaded'],
    ['429 Rate limit reached for gpt-x. Limit 3, Used 3. Add a payment method at https://platform.openai.com/account/billing', 'busy'],
    ['429 Rate limit reached for gpt-x on requests per day (RPD): Limit 200, Used 200. Please try again in 7m12s. /account/billing', 'day'],
    // A 403 with a reason, and one with none: nothing proves that the key is wrong.
    [
      'unexpected status 403 Forbidden: {"error":{"message":"Project does not have access to model gpt-x","code":"model_not_found"}}',
      'model',
    ],
    ['403 {"error":{"message":"Your project does not have access to the model gpt-x"}}', 'model'],
    ['API Error: 403 {"error":{"type":"permission_error","message":"made-up"}}', 'key'],
    ['API Error: 403 {"error":{"type":"forbidden","message":"Request not allowed"}}', 'limit'],
    ['API Error: Connection error.', 'down'],
    ['stream disconnected before completion', 'down'],
    // Google's limits, as its API and the Gemini CLI word them.
    [`${QUOTA} limit: 0, model: gemini-3.1-pro\nPlease retry in 34.07s.`, 'no-quota'],
    [`${QUOTA} limit: 10, model: gemini-3.1-pro\nPlease retry in 34.074824224s.\nSuggested retry after 34s.`, 'busy'],
    [`${QUOTA} limit: 0.5, model: gemini-3.1-pro\nPlease retry in 900ms.`, 'busy'],
    ['You have exhausted your daily quota on this model.', 'day'],
    [`${QUOTA} limit: 50 {"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"} Please retry in 20s.`, 'day'],
    // Nothing says which limit it is, or the time to wait is no short one.
    [`${QUOTA} limit: 50, model: gemini-3.1-pro`, 'limit'],
    [`${QUOTA} limit: 50, model: gemini-3.1-pro\nPlease retry in 7200s.`, 'limit'],
    ['Your project has exceeded its monthly spending cap.', 'limit'],
    ['The model is overloaded. Please try again later.', 'overloaded'],
    ['503 {"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}', 'overloaded'],
    ['Prompt is too long', 'too-long'],
    ['The model `gpt-x` does not exist or you do not have access to it.', 'model'],
    ['API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-x"}}', 'model'],
    ['API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"messages: bad"}}', 'other'],
    // OpenAI refuses how the request is built: as `codex exec` gives it, and as the app server gives it.
    [
      `{"type":"error","error":{"type":"invalid_request_error","code":"invalid_json_schema","message":"Invalid schema for response_format 'codex_output_schema': In context=('properties','billing'), schema must have a 'type' key.","param":"text.format.schema"},"status":400}`,
      'request',
    ],
    ["Invalid schema for function 'read_report': schema must be a JSON Schema of 'type: \"object\"'", 'request'],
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
    expect(modelErrorKind({ status: 403 })).toBe('limit');
    expect(modelErrorKind({ status: 503, text: 'whatever' })).toBe('down');
    expect(modelErrorKind({ type: 'rate_limit' })).toBe('busy');
    expect(modelErrorKind({ status: 429, type: 'insufficient_quota' })).toBe('limit');
    // The status alone does not say whether the calls came too fast.
    expect(modelErrorKind({ status: 429 })).toBe('limit');
  });
});

describe('modelErrorText', () => {
  const KINDS = [
    'key',
    'login',
    'no-key',
    'plan',
    'credit',
    'limit',
    'no-quota',
    'day',
    'busy',
    'overloaded',
    'down',
    'too-long',
    'model',
    'feature',
    'place',
    'request',
    'other',
  ] as const;

  it('says in full sentences what to do, with nothing private, for each provider, kind and run', () => {
    for (const provider of ['claude', 'codex', 'gemini'] as const)
      for (const run of ['chat', 'job', 'draft'] as const)
        for (const kind of KINDS) {
          const text = modelErrorText({ provider, kind, run });
          expect(leaksIn(text), text).toEqual([]);
          expect(text).toMatch(/^[A-Z].*\.$/);
          expect(text).not.toMatch(/\b\d{3}\b/);
          if (run === 'draft') expect(text).not.toMatch(/message|\bchats?\b/i);
        }
  });

  it('says which limit of Google it is', () => {
    const text = (kind: Parameters<typeof modelErrorText>[0]['kind']) => modelErrorText({ provider: 'gemini', kind, run: 'chat' });
    expect(text('no-quota')).toBe(
      'Your Google key cannot use this model for free. The owner can choose another model in Settings, or turn on billing at Google.',
    );
    expect(text('day')).toBe(
      "Your Google key has used all its calls to this model for today. Wait until Google's limit starts again, or the owner can choose another model in Settings.",
    );
    // The answer names no reason: neither does Madison.
    expect(text('limit')).toBe('Google refused this request. The owner can check the key, its quota and its billing at Google.');
    expect(text('overloaded')).toBe(
      'Google is busy with this model. Try again in a minute, or the owner can choose another model in Settings.',
    );
  });

  it('says to a chat of all members that the owner changes the key, the account and the model', () => {
    for (const provider of ['claude', 'codex', 'gemini'] as const)
      for (const run of ['chat', 'job', 'draft'] as const)
        for (const kind of KINDS) {
          const text = modelErrorText({ provider, kind, run });
          if (/\b(?:add|use|choose|check|change|turn on|log in)\b/i.test(text)) expect(text).toMatch(/\bthe owner can\b/i);
        }
  });

  it('says to the owner what to do with their key, and not who can do it', () => {
    for (const provider of ['claude', 'codex', 'gemini'] as const)
      for (const kind of KINDS) {
        const text = ownerText(modelErrorText({ provider, kind, run: 'chat' }));
        expect(text).not.toMatch(/\bowner\b|the key that Madison uses/i);
        expect(text).toMatch(/^[A-Z].*\.$/);
        expect(ownerText(modelErrorText({ provider, kind, run: 'chat' }), { at: 'setup' })).not.toMatch(/Settings| [,.]|,\./);
      }
    const said = (kind: Parameters<typeof modelErrorText>[0]['kind'], options?: Parameters<typeof ownerText>[1]) =>
      ownerText(modelErrorText({ provider: 'claude', kind, run: 'chat' }), options);
    expect(said('key')).toBe('Anthropic refused your key. Change it in Settings.');
    expect(said('key', { at: 'key' })).toBe('Anthropic refused your key. Change it.');
    expect(said('credit')).toBe('Your Anthropic account has no credit left. Add credit at Anthropic.');
    expect(said('plan')).toBe('Your Claude plan reached its limit. Wait until Anthropic resets it, or use an API key in Settings.');
    expect(said('key', { at: 'setup' })).toBe('Anthropic refused your key. Change it.');
    // The button for the key gives no other provider and no other model: these stay in Settings.
    for (const kind of ['plan', 'feature', 'model', 'day', 'no-quota', 'place'] as const)
      expect(said(kind, { at: 'key' })).toMatch(/ in Settings\b/);
    expect(said('plan', { at: 'setup' })).toBe(
      'Your Claude plan reached its limit. Wait until Anthropic resets it, or choose another provider.',
    );
    expect(said('model', { at: 'setup' })).toBe('Anthropic does not offer the chosen model to your key. Choose another provider.');
    // Another text of Madison keeps its words.
    const other = 'Type its key in Settings, under Model provider, or in the settings file.';
    expect(ownerText(other, { at: 'setup' })).toBe(other);
    expect(said('feature', { at: 'setup' })).toBe(
      'Your Anthropic organization does not allow a feature that Madison needs. Use a key of another organization, or another provider.',
    );
  });

  it('a job that is over does not say to try again', () => {
    for (const kind of KINDS)
      if (kind !== 'too-long' && kind !== 'request') {
        const text = modelErrorText({ provider: 'claude', kind, run: 'job' });
        expect(text).toMatch(/ Later checks run as planned\.$/);
        expect(text).not.toMatch(/try again/i);
      }
  });

  it('knows what an owner can change', () => {
    const fixes = Object.fromEntries(KINDS.map((kind) => [kind, modelErrorFix(kind)]));
    expect(KINDS.filter((kind) => fixes[kind] === 'key')).toEqual(['key', 'login', 'no-key', 'plan', 'feature']);
    expect(KINDS.filter((kind) => fixes[kind] === 'model')).toEqual(['no-quota', 'day', 'model', 'place']);
    expect([modelErrorFix(undefined), modelErrorFix('toString')]).toEqual([null, null]);
    expect(noKeyText('gemini')).toBe('Madison has no Gemini API key yet. The owner can add it in Settings.');
  });

  it('a refused request is a fault of Madison: no new try, and no promise for later', () => {
    for (const run of ['chat', 'job', 'draft'] as const)
      expect(modelErrorText({ provider: 'codex', kind: 'request', run })).toBe(
        "OpenAI refused Madison's request. This is a fault in Madison, not in your key or account.",
      );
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
