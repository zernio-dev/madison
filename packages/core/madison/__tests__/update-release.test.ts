import { describe, expect, it } from 'vitest';

import { isNewer, updateCommand, versionOf, versionOfRedirect } from '../updates/release';

const PAGE = 'https://github.com/zernio-dev/madison/releases/tag/';

describe('the version that GitHub names', () => {
  it('takes the page of a release of Madison, and nothing else', () => {
    expect(versionOfRedirect(`${PAGE}v0.1.4`)).toBe('0.1.4');
    expect(versionOfRedirect(`${PAGE}v10.20.300`)).toBe('10.20.300');
    for (const other of [
      null,
      '',
      'https://github.com/zernio-dev/madison/releases',
      `${PAGE}0.1.4`,
      `${PAGE}v0.1`,
      `${PAGE}v0.1.4-rc.1`,
      `${PAGE}v0.1.4?x=1`,
      `${PAGE}v0.1.4\n`,
      `${PAGE}v0.1.4;touch x`,
      `${PAGE}v0.1.$(id)`,
      `${PAGE}v00.1.4`,
      `${PAGE}v0.1.1234567`,
      `${PAGE}v0.1.４`,
      `/zernio-dev/madison/releases/tag/v0.1.4`,
      'http://github.com/zernio-dev/madison/releases/tag/v0.1.4',
      'https://github.com/other/madison/releases/tag/v0.1.4',
      'https://github.com.example.com/zernio-dev/madison/releases/tag/v0.1.4',
      'https://example.com/?https://github.com/zernio-dev/madison/releases/tag/v0.1.4',
    ])
      expect(versionOfRedirect(other), String(other)).toBeNull();
  });

  it('reads a stored version with the same care', () => {
    expect(versionOf('0.1.4')).toBe('0.1.4');
    for (const other of [undefined, null, 14, 'v0.1.4', '0.1.4 && id']) expect(versionOf(other)).toBeNull();
  });

  it('compares numbers, not text', () => {
    expect(isNewer('0.1.10', '0.1.9')).toBe(true);
    expect(isNewer('0.2.0', '0.1.99')).toBe(true);
    expect(isNewer('1.0.0', '0.99.99')).toBe(true);
    expect(isNewer('0.1.9', '0.1.10')).toBe(false);
    expect(isNewer('0.1.3', '0.1.3')).toBe(false);
    expect(isNewer('0.1.3', '1.0.0')).toBe(false);
    expect(isNewer('latest', '0.1.3')).toBe(false);
  });
});

describe('the command of the update', () => {
  it('is the one of the install, with the tag in its place for a clone', () => {
    expect(updateCommand('npx @zernio/madison@latest update --dir "/my apps/madison"', '0.1.4')).toBe(
      'npx @zernio/madison@latest update --dir "/my apps/madison"',
    );
    expect(updateCommand('cd "/x {version}" && git fetch --tags && git checkout {version} && scripts/setup', '0.1.4')).toBe(
      'cd "/x {version}" && git fetch --tags && git checkout v0.1.4 && scripts/setup',
    );
  });

  it('is none when the install does not say one', () => {
    for (const setting of [undefined, '', '  ']) expect(updateCommand(setting, '0.1.4')).toBeNull();
  });
});
