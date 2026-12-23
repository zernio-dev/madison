import { afterEach, describe, expect, it, vi } from 'vitest';

import { installKind } from '@madison/core/madison/install-mode';

import { isLocalAuth } from '@/libs/auth/config';

import { hasSetup, isSelfHosted } from '../self-hosted';

// The web app's isSelfHosted is installKind's answer, the one rule for the kind of install, and the same answer as the local
// login (isLocalAuth), which it was before.

const cases: { name: string; settings: Record<string, string>; selfHosted: boolean; setup: boolean }[] = [
  { name: 'local login', settings: { MADISON_AUTH: 'local' }, selfHosted: true, setup: true },
  {
    name: 'local login with the mode named',
    settings: { MADISON_AUTH: 'local', MADISON_MODE: 'self-hosted' },
    selfHosted: true,
    setup: true,
  },
  { name: 'local login in cloud mode', settings: { MADISON_AUTH: 'local', MADISON_MODE: 'cloud' }, selfHosted: true, setup: true },
  { name: 'local login with a wrong mode', settings: { MADISON_AUTH: 'local', MADISON_MODE: 'clouds' }, selfHosted: true, setup: true },
  { name: 'the cloud', settings: { MADISON_MODE: 'cloud' }, selfHosted: false, setup: true },
  { name: 'the single hosted install (Log in with Zernio)', settings: {}, selfHosted: false, setup: false },
  { name: 'a word other than local', settings: { MADISON_AUTH: 'Local' }, selfHosted: false, setup: false },
  { name: 'a wrong mode', settings: { MADISON_MODE: 'clouds' }, selfHosted: false, setup: false },
];

describe('isSelfHosted', () => {
  afterEach(() => vi.unstubAllEnvs());

  for (const { name, settings, selfHosted, setup } of cases) {
    it(`${name}: ${selfHosted ? 'self-hosted' : 'not self-hosted'}, ${setup ? 'with' : 'without'} the set-up steps`, () => {
      vi.stubEnv('MADISON_AUTH', settings.MADISON_AUTH ?? '');
      vi.stubEnv('MADISON_MODE', settings.MADISON_MODE ?? '');
      expect(isSelfHosted()).toBe(selfHosted);
      expect(isSelfHosted()).toBe(installKind() === 'self-hosted');
      expect(isSelfHosted()).toBe(isLocalAuth());
      expect(hasSetup()).toBe(setup);
    });
  }
});
