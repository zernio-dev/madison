import { afterEach, describe, expect, it, vi } from 'vitest';

import { cloudMode, installKind, madisonMode } from '../install-mode';

describe('installKind', () => {
  it('is self-hosted with local login, whatever the mode', () => {
    expect(installKind({ MADISON_AUTH: 'local' })).toBe('self-hosted');
    expect(installKind({ MADISON_AUTH: 'local', MADISON_MODE: 'cloud' })).toBe('self-hosted');
  });
  it('is cloud with MADISON_MODE=cloud and another login', () => {
    expect(installKind({ MADISON_MODE: 'cloud' })).toBe('cloud');
    expect(installKind({ MADISON_MODE: ' cloud ', MADISON_AUTH: 'cloud' })).toBe('cloud');
  });
  it('is the single hosted install otherwise, also for a wrong MADISON_MODE', () => {
    for (const settings of [{}, { MADISON_AUTH: '' }, { MADISON_MODE: 'self-hosted' }, { MADISON_MODE: 'Cloud' }])
      expect(installKind(settings)).toBe('hosted');
  });
});

afterEach(() => vi.unstubAllEnvs());

describe('madisonMode', () => {
  it('is self-hosted when MADISON_MODE is unset, empty or self-hosted', () => {
    for (const settings of [{}, { MADISON_MODE: '' }, { MADISON_MODE: 'self-hosted' }, { MADISON_MODE: ' self-hosted\n' }]) {
      expect(madisonMode(settings)).toBe('self-hosted');
      expect(cloudMode(settings)).toBe(false);
    }
  });
  it('is cloud only for the word cloud, with spaces trimmed as the settings check trims them', () => {
    expect(madisonMode({ MADISON_MODE: 'cloud' })).toBe('cloud');
    expect(cloudMode({ MADISON_MODE: ' cloud\n' })).toBe(true);
  });
  it('throws on any other word, so a typo never runs as the wrong mode', () => {
    for (const mode of ['Cloud', 'hosted', 'selfhosted']) expect(() => madisonMode({ MADISON_MODE: mode })).toThrow(/MADISON_MODE/);
  });
  it('reads the process settings by default', () => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    expect(cloudMode()).toBe(true);
  });
});
