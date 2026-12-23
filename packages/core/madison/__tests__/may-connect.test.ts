import { describe, expect, it } from 'vitest';

import { type InstallState, mayConnect, maySignIn } from '../zernio-login/may-connect';

const ana = { zernioUserId: 'ana', zernioWorkspaceId: 'w1', reached: [] };
const ben = { zernioUserId: 'ben', zernioWorkspaceId: 'w1', reached: [] };
const use = { connections: ['connection-1'], rules: [] };
const notInUse = { connections: [], rules: [] };
const fresh: InstallState = {
  owner: { state: 'none' },
  key: { state: 'none' },
  known: null,
  use: notInUse,
  everConnected: false,
  signedIn: false,
  used: false,
};
const install = (more: Partial<InstallState>): InstallState => ({ ...fresh, used: true, use, everConnected: true, ...more });
const anasKey = { state: 'known', zernioUserId: 'ana', zernioWorkspaceId: 'w1' } as const;
const withAnasKey = { key: anasKey, known: 'w1' };

describe('who may connect a self-hosted install with their Zernio login', () => {
  it('is anybody on a Madison that nobody used, also with ad accounts in its madison.yaml', () => {
    expect(mayConnect(fresh, ana)).toBe('allowed');
    expect(mayConnect({ ...fresh, use }, ana)).toBe('allowed');
  });

  it('is only the owner once the install knows them, also in a browser with a session', () => {
    const owned = install({ owner: { state: 'known', zernioUserId: 'ana' }, known: 'w1' });
    expect(mayConnect(owned, ana)).toBe('allowed');
    expect(mayConnect(owned, ben)).toBe('not_owner');
    expect(mayConnect({ ...owned, signedIn: true }, ben)).toBe('not_owner');
    // A key of another person does not change that.
    expect(mayConnect({ ...owned, key: { state: 'known', ...ben } }, ben)).toBe('not_owner');
  });

  it('is the person of the key on an install of before the login', () => {
    expect(mayConnect(install(withAnasKey), ana)).toBe('allowed');
    expect(mayConnect(install({ key: anasKey }), ben)).toBe('not_owner');
  });

  it('is only the person of the key with a session too: the browser can be logged in at Zernio as somebody else', () => {
    expect(mayConnect(install({ key: anasKey, signedIn: true }), ben)).toBe('not_owner');
    expect(mayConnect(install({ ...withAnasKey, signedIn: true }), ana)).toBe('allowed');
  });

  it('is nobody when Zernio does not answer for the key on file, also with a session', () => {
    expect(mayConnect(install({ key: { state: 'unknown' } }), ana)).toBe('key_not_checked');
    expect(mayConnect(install({ key: { state: 'unknown' }, signedIn: true }), ana)).toBe('key_not_checked');
  });

  it('is only somebody with a session after Zernio stopped to accept the key: nothing else names the owner', () => {
    const dead = install({ key: { state: 'refused' }, use: notInUse });
    expect(mayConnect(dead, ana)).toBe('key_refused');
    expect(mayConnect({ ...dead, signedIn: true }, ana)).toBe('allowed');
    expect(mayConnect({ ...dead, signedIn: true, owner: { state: 'known', zernioUserId: 'ana' } }, ben)).toBe('not_owner');
  });

  it('is nobody on an install with data and nothing that names its owner', () => {
    expect(mayConnect(install({}), ana)).toBe('owner_not_known');
  });

  it('is nobody when the owner cannot be read (another MADISON_SECRET_KEY), also with a key or a session', () => {
    const state = install({ owner: { state: 'unreadable' }, key: anasKey, signedIn: true });
    expect(mayConnect(state, ana)).toBe('owner_not_known');
  });

  it('is not the right person with another Zernio workspace: its ad accounts are others', () => {
    const elsewhere = { ...ana, zernioWorkspaceId: 'w2' };
    const owner = { state: 'known', zernioUserId: 'ana' } as const;
    expect(mayConnect(install({ owner, known: 'w1' }), elsewhere)).toBe('other_workspace');
    expect(mayConnect(install(withAnasKey), elsewhere)).toBe('other_workspace');
    expect(mayConnect(install(withAnasKey), { ...ana, zernioWorkspaceId: null })).toBe('other_workspace');
    expect(mayConnect(install({ owner, known: 'w1', use: { connections: [], rules: ['r1'] } }), elsewhere)).toBe('other_workspace');
    // With no id that is known, one of the rules is the proof.
    const unknown = install({ owner, known: null, use: { connections: [], rules: ['gone', 'r1'] } });
    expect(mayConnect(unknown, { ...elsewhere, reached: [] })).toBe('other_workspace');
    expect(mayConnect(unknown, { ...elsewhere, reached: ['r1'] })).toBe('allowed');
    // The login is the newer word on the workspace.
    expect(mayConnect(install({ owner, known: 'w2', key: anasKey }), elsewhere)).toBe('allowed');
  });

  it('may take another Zernio workspace before an ad account is chosen and a rule is made', () => {
    const elsewhere = { ...ana, zernioWorkspaceId: 'w2' };
    expect(mayConnect(install({ ...withAnasKey, use: notInUse }), elsewhere)).toBe('allowed');
    expect(mayConnect(install({ ...withAnasKey, use: notInUse }), { ...ben, zernioWorkspaceId: 'w2' })).toBe('not_owner');
  });

  it('is the right person when nothing names the workspace of before and the new login sees the ad accounts', () => {
    const state = install({ key: { state: 'refused' }, signedIn: true });
    expect(mayConnect(state, { ...ana, reached: ['connection-1'] })).toBe('allowed');
    expect(mayConnect(state, ana)).toBe('other_workspace');
  });

  it('may log in from another Zernio workspace: the install keeps what it uses', () => {
    const elsewhere = { ...ana, zernioWorkspaceId: 'w2' };
    expect(maySignIn(install({ owner: { state: 'known', zernioUserId: 'ana' }, known: 'w1' }), elsewhere)).toBe('allowed');
    expect(maySignIn(install({ key: anasKey }), elsewhere)).toBe('allowed');
    expect(maySignIn(install({ key: anasKey, signedIn: true }), ben)).toBe('not_owner');
    expect(maySignIn(install({}), ana)).toBe('owner_not_known');
    // What this login would be compared with is gone: it makes nobody the owner.
    expect(maySignIn(fresh, ana)).toBe('start_again');
  });
});
