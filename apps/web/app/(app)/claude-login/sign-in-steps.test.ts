import { describe, expect, it } from 'vitest';
import type { AgentLogin } from '@madison/core/madison/agent-login';

import { signInOf } from './sign-in-steps';

const login = (over: Partial<AgentLogin> = {}) => ({
  setup: 'docker' as const,
  kind: null,
  setting: null,
  loginSource: null,
  ...over,
});
const codes = (needed: Parameters<typeof signInOf>[0]) => signInOf(needed).steps.flatMap(({ code }) => (code ? [code] : []));

describe('signInOf', () => {
  it('in Docker, no login and one that has ended give the key field and the command', () => {
    expect(signInOf(login())).toEqual({ way: 'key', reason: null, steps: [] });
    expect(signInOf(login({ kind: 'login' }))).toEqual({ way: 'key', reason: 'Your Claude login has ended.', steps: [] });
  });
  it('a refused key that is saved in Madison is replaced in the field; one that was just removed says nothing', () => {
    const key = { kind: 'api_key', setting: 'ANTHROPIC_API_KEY' } as const;
    expect(signInOf(login({ ...key, loginSource: 'app' }))).toMatchObject({
      way: 'key',
      reason: 'Claude does not accept the saved API key.',
    });
    expect(signInOf(login({ ...key, loginSource: null }))).toMatchObject({ way: 'key', reason: null });
  });
  it('a refused token of .env: the command, which turns it off', () => {
    expect(signInOf(login({ kind: 'token', setting: 'CLAUDE_CODE_OAUTH_TOKEN', loginSource: 'settings' }))).toMatchObject({
      way: 'command',
      reason: 'Claude does not accept the subscription token in .env.',
    });
  });
  it('a refused login of .env of a kind that is not known: the command, because the field is not there while .env wins', () => {
    for (const kind of [null, 'login'] as const)
      expect(signInOf(login({ kind, loginSource: 'settings' }))).toEqual({
        way: 'command',
        reason: 'Claude does not accept the login in .env.',
        steps: [],
      });
  });
  it('the key field is never the way while the settings of the agent have a login: the page then has no field', () => {
    for (const kind of [null, 'login', 'token', 'api_key', 'cloud', 'other'] as const) {
      const { way, reason } = signInOf(login({ kind, loginSource: 'settings' }));
      expect(way).not.toBe('key');
      expect(reason).toBeTruthy();
    }
  });
  it('a refused key of .env: where it is, and how the agent reads it', () => {
    expect(codes(login({ kind: 'api_key', setting: 'ANTHROPIC_API_KEY', loginSource: 'settings' }))).toEqual([
      'ANTHROPIC_API_KEY=<the key>',
      'docker compose up -d agent',
    ]);
  });
  it('without Docker, and for an agent that cannot say where its login is, the command alone', () => {
    for (const kind of [null, 'login'] as const) {
      expect(signInOf(login({ setup: 'computer', kind })).way).toBe('command');
      expect(signInOf(login({ kind, loginSource: undefined })).way).toBe('command');
    }
  });
  it('no way asks a person to copy a token', () => {
    for (const setup of ['docker', 'computer'] as const)
      for (const kind of [null, 'login', 'token', 'api_key', 'cloud', 'other'] as const)
        for (const loginSource of [null, 'app', 'settings', undefined] as const)
          expect(JSON.stringify(signInOf(login({ setup, kind, loginSource })))).not.toMatch(/setup-token|<the token>/);
  });
});
