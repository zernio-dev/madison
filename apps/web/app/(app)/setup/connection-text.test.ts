import { describe, expect, it } from 'vitest';

import { codexText } from './connection-text';

type CodexModel = Parameters<typeof codexText>[0];

describe('the Codex row', () => {
  it('an expired ChatGPT login (refused): login needed, with one line', () => {
    const model: CodexModel = { runtime: 'codex', needed: true, signedIn: false, how: null, refused: 'login' };
    expect(codexText(model)).toEqual({
      label: 'Login needed',
      variant: 'warning',
      help: null,
      line: 'Your ChatGPT login has expired. Log in again.',
    });
  });

  it('a refused key: says which key, never as a ChatGPT login', () => {
    const settings: CodexModel = { runtime: 'codex', needed: true, signedIn: false, how: 'settings_key', refused: 'key' };
    expect(codexText(settings)).toMatchObject({ label: 'Key refused', variant: 'danger' });
    expect(codexText(settings).line).toMatch(/OPENAI_API_KEY in \.env/);
    const typed: CodexModel = { runtime: 'codex', needed: true, signedIn: false, how: 'app_key', refused: 'key' };
    expect(codexText(typed).line).toMatch(/replace it in the panel above/);
    expect(codexText(typed).line).not.toMatch(/ChatGPT/);
  });

  it('a refused key of codex login: a key refused, never an expired ChatGPT login (ZERNIO-4989)', () => {
    const model: CodexModel = { runtime: 'codex', needed: true, signedIn: false, how: null, refused: 'login_key' };
    expect(codexText(model)).toMatchObject({ label: 'Key refused', variant: 'danger' });
    expect(codexText(model).line).toMatch(/refused the API key that Codex logged in with \(codex login\)/);
    expect(codexText(model).line).not.toMatch(/expired/);
  });

  it("a custom endpoint: a key needed while it has none, and its refusal is the endpoint's (ZERNIO-4989)", () => {
    const missing: CodexModel = { runtime: 'codex', needed: true, signedIn: false, how: null, endpoint: true, endpointKeyMissing: true };
    expect(codexText(missing)).toMatchObject({ label: 'Key needed', variant: 'warning' });
    // OPENAI_API_KEY alone in .env goes to OpenAI, past an endpoint chosen in the page: the line names the pair.
    expect(codexText(missing)?.line).toContain('Give it a key where its address is');
    expect(codexText(missing)?.line).toContain('OPENAI_API_KEY next to OPENAI_BASE_URL in .env');
    expect(codexText(missing).line).toMatch(/custom endpoint that has no key/);
    const refused: CodexModel = { runtime: 'codex', needed: true, signedIn: false, how: 'app_key', refused: 'key', endpoint: true };
    expect(codexText(refused).line).toMatch(/^The endpoint refused the API key/);
  });

  it('nothing refused: the badge says it, with no line', () => {
    for (const how of ['settings_key', 'app_key', 'chatgpt', 'api_key'] as const)
      expect(codexText({ runtime: 'codex', needed: false, signedIn: true, how })).toEqual({
        label: 'Logged in',
        variant: 'success',
        help: null,
        line: null,
      });
  });
});
