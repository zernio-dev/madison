import { describe, expect, it, vi } from 'vitest';

import { readAuthConfig } from '../config';

const env = {
  ZERNIO_OAUTH_CLIENT_ID: 'id',
  ZERNIO_OAUTH_CLIENT_SECRET: 'secret',
  BETTER_AUTH_SECRET: 'x'.repeat(32),
};

describe('readAuthConfig', () => {
  it('defaults to production Zernio', () => {
    expect(readAuthConfig(env)).toMatchObject({ zernioUrl: 'https://zernio.com', clientId: 'id', baseUrl: undefined });
  });

  it('names what is missing without printing any value', () => {
    expect(() => readAuthConfig({ ...env, ZERNIO_OAUTH_CLIENT_SECRET: undefined, BETTER_AUTH_SECRET: 'short' })).toThrow(
      'Madison auth is not configured: check ZERNIO_OAUTH_CLIENT_SECRET, BETTER_AUTH_SECRET',
    );
  });

  it('needs only the secret in local mode: no owner email, no Zernio client', () => {
    const local = { MADISON_AUTH: 'local', BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET };
    expect(readAuthConfig(local)).toEqual({ mode: 'local', secret: env.BETTER_AUTH_SECRET });
    // An owner email of an older install is not read.
    expect(readAuthConfig({ ...local, MADISON_OWNER_EMAIL: 'pat@example.com' })).toEqual({ mode: 'local', secret: env.BETTER_AUTH_SECRET });
    expect(() => readAuthConfig({ ...local, BETTER_AUTH_SECRET: 'short' })).toThrow(
      'Madison auth is not configured: check BETTER_AUTH_SECRET',
    );
  });

  it.each([undefined, '', 'Local', 'zernio'])('stays on Log in with Zernio when MADISON_AUTH is %j', (mode) => {
    expect(readAuthConfig({ ...env, MADISON_AUTH: mode })).toMatchObject({ clientId: 'id' });
    expect(() => readAuthConfig({ MADISON_AUTH: mode, BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET })).toThrow('ZERNIO_OAUTH_CLIENT_ID');
  });
});

describe('readAuthConfig in a hosted Madison (MADISON_MODE=cloud)', () => {
  const cloud = {
    MADISON_MODE: 'cloud',
    GOOGLE_CLIENT_ID: 'google-id',
    GOOGLE_CLIENT_SECRET: 'google-secret',
    TURNSTILE_SECRET_KEY: 'turnstile-secret',
    TURNSTILE_SITE_KEY: 'turnstile-site',
    BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET,
    BETTER_AUTH_URL: 'https://app.example.org',
  };

  it('logs in with Google behind Turnstile, with 200 new workspaces a day by default, and needs no Zernio client', () => {
    expect(readAuthConfig(cloud)).toEqual({
      mode: 'cloud',
      signIn: 'google',
      zernio: null,
      secret: env.BETTER_AUTH_SECRET,
      baseUrl: 'https://app.example.org',
      googleClientId: 'google-id',
      googleClientSecret: 'google-secret',
      turnstileSecretKey: 'turnstile-secret',
      turnstileSiteKey: 'turnstile-site',
      caps: expect.objectContaining({ signUpsPerDay: 200, infraUsdPerDayTotal: 100 }),
    });
    expect(readAuthConfig({ ...cloud, MADISON_CAP_SIGNUPS_PER_DAY: '5' })).toMatchObject({ caps: { signUpsPerDay: 5 } });
    // 0 is how the hosted deploy closes sign-ups (cloud-deploy.yml): it must be read as 0, not as no cap or the default.
    expect(readAuthConfig({ ...cloud, MADISON_CAP_SIGNUPS_PER_DAY: '0' })).toMatchObject({ caps: { signUpsPerDay: 0 } });
  });

  it('takes the word of MADISON_SIGN_IN, and stays with Google when the word is unknown or the client is not whole', () => {
    const client = { ZERNIO_LOGIN_CLIENT_ID: 'madison-client', ZERNIO_LOGIN_CLIENT_SECRET: 'made-up-client-value' };
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const signIn = (over: Record<string, string | undefined>) => (readAuthConfig({ ...cloud, ...over }) as { signIn: string }).signIn;
    for (const word of ['google', 'both', 'zernio']) expect(signIn({ ...client, MADISON_SIGN_IN: word })).toBe(word);
    expect(signIn(client)).toBe('google');
    expect(log).not.toHaveBeenCalled();
    for (const over of [
      { ...client, MADISON_SIGN_IN: 'zernoi' },
      { MADISON_SIGN_IN: 'zernio' },
      { ZERNIO_LOGIN_CLIENT_ID: 'madison-client', MADISON_SIGN_IN: 'both' },
      { ...client, ZERNIO_LOGIN_CLIENT_ID: ' ', MADISON_SIGN_IN: 'both' },
    ])
      expect(signIn(over)).toBe('google');
    expect(log).toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain('made-up-client-value');
    log.mockRestore();
  });

  it('names what is missing without printing any value', () => {
    expect(() => readAuthConfig({ ...cloud, GOOGLE_CLIENT_SECRET: ' ', TURNSTILE_SECRET_KEY: undefined })).toThrow(
      'Madison auth is not configured: check GOOGLE_CLIENT_SECRET, TURNSTILE_SECRET_KEY',
    );
    // Google's redirect and Turnstile's host check need the address; it never comes from the request.
    expect(() => readAuthConfig({ ...cloud, BETTER_AUTH_URL: undefined })).toThrow('check BETTER_AUTH_URL');
    expect(() => readAuthConfig({ ...cloud, MADISON_CAP_SIGNUPS_PER_DAY: 'lots' })).toThrow('MADISON_CAP_SIGNUPS_PER_DAY');
  });

  it('refuses local login beside it', () => {
    expect(() => readAuthConfig({ ...cloud, MADISON_AUTH: 'local' })).toThrow('MADISON_MODE=cloud cannot have MADISON_AUTH=local');
  });

  it.each(['', 'self-hosted'])('is off for MADISON_MODE=%j', (mode) => {
    expect(readAuthConfig({ ...env, ...cloud, MADISON_MODE: mode })).toMatchObject({ clientId: 'id' });
  });

  it.each(['Cloud', 'hosted'])('stops on MADISON_MODE=%j, a word that is no mode', (mode) => {
    expect(() => readAuthConfig({ ...env, ...cloud, MADISON_MODE: mode })).toThrow('MADISON_MODE must be self-hosted or cloud');
  });
});
