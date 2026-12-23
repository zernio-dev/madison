import { describe, expect, it } from 'vitest';
import { madisonAccounts } from '../config';
import { madisonWorkspaces, madisonWorkspace } from '../workspaces';

describe('Madison workspaces', () => {
  it('has one workspace, whose settings are the accounts of config.ts', () => {
    expect(madisonWorkspaces().map(({ id }) => id)).toEqual(['zernio']);
    expect(madisonWorkspace('zernio').accounts).toBe(madisonAccounts());
    // Every account names the workspace its rows belong to.
    expect(madisonAccounts().map((account) => account.workspaceId)).toEqual(['zernio', 'zernio']);
    expect(madisonWorkspace('zernio').name).toBe('Acme');
  });

  it('refuses a workspace it does not have', () => {
    expect(() => madisonWorkspace('acme')).toThrow('Madison has no workspace acme');
  });
});
