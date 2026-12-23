import { beforeEach, describe, expect, it } from 'vitest';

import { forgetConnects, newConnectState, openCloudConnect, recallConnect, rememberConnect, sealCloudConnect } from '../pending-connects';

const HOUR = 60 * 60 * 1000;

beforeEach(forgetConnects);

describe('the logins that wait for the person to come back', () => {
  it('makes a long random state each time', () => {
    const states = new Set(Array.from({ length: 50 }, newConnectState));
    expect(states.size).toBe(50);
    for (const state of states) expect(state).toMatch(/^[0-9a-f]{32}$/);
  });
  it('knows the login of a state it made, until an hour has passed, and nothing else', () => {
    rememberConnect('a'.repeat(32), 'google', 'c'.repeat(24), 1000);
    expect(recallConnect('a'.repeat(32), 1000 + HOUR - 1)).toEqual({ platform: 'google', connectionId: 'c'.repeat(24) });
    expect(recallConnect('a'.repeat(32), 1000 + HOUR)).toBeNull();
    expect(recallConnect('b'.repeat(32), 1000)).toBeNull();
  });
  it('keeps at most 20, and lets the oldest go first', () => {
    for (let n = 0; n < 25; n++) rememberConnect(String(n).padStart(32, '0'), 'meta', 'c'.repeat(24), 1000 + n);
    expect(recallConnect('0'.repeat(32), 2000)).toBeNull();
    expect(recallConnect(String(24).padStart(32, '0'), 2000)).not.toBeNull();
    let kept = 0;
    for (let n = 0; n < 25; n++) if (recallConnect(String(n).padStart(32, '0'), 2000)) kept++;
    expect(kept).toBeLessThanOrEqual(20);
  });
});

describe('the signed cookie of a login in the cloud', () => {
  const SECRET = 'a-test-secret-of-at-least-32-characters-0000';
  const login = { workspaceId: 'ws-1', userId: 'u1', state: 'a'.repeat(32), platform: 'meta' as const, connectionId: 'c'.repeat(24) };
  const where = { workspaceId: 'ws-1', userId: 'u1', state: 'a'.repeat(32) };

  it('opens for its workspace and state, until an hour has passed', () => {
    const cookie = sealCloudConnect(SECRET, login, 1000);
    expect(openCloudConnect(SECRET, cookie, where, 1000 + HOUR - 1)).toEqual({ platform: 'meta', connectionId: 'c'.repeat(24) });
    expect(openCloudConnect(SECRET, cookie, where, 1000 + HOUR)).toBeNull();
    expect(openCloudConnect(SECRET, cookie, { ...where, workspaceId: 'ws-2' }, 1000)).toBeNull();
    expect(openCloudConnect(SECRET, cookie, { ...where, state: 'b'.repeat(32) }, 1000)).toBeNull();
    expect(openCloudConnect(SECRET, cookie, { ...where, userId: 'u2' }, 1000)).toBeNull();
  });

  it('opens for nothing that this app did not sign, as it signed it', () => {
    const cookie = sealCloudConnect(SECRET, login, 1000);
    const [payload, mac] = cookie.split('.');
    const changed = Buffer.from(JSON.stringify({ ...login, workspaceId: 'ws-2', until: 1000 + HOUR })).toString('base64url');
    for (const forged of [
      undefined,
      '',
      payload!,
      `${payload}.`,
      `${changed}.${mac}`,
      `${payload}.${mac}.x`,
      `${payload}.${mac!.slice(0, -2)}`,
      sealCloudConnect('another-secret-of-at-least-32-characters-00', login, 1000),
    ])
      expect(
        openCloudConnect(SECRET, forged, { ...where, workspaceId: forged === `${changed}.${mac}` ? 'ws-2' : 'ws-1' }, 1000),
      ).toBeNull();
  });
});
