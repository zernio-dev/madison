import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shownCompanyName } from '../setup/company-name';

let folder: string;

/** A madison.yaml with this workspace block, and the rest as in examples/company. */
const withFile = (workspace: string) => writeFileSync(join(folder, 'madison.yaml'), `${workspace}accounts: []\n`);

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'madison-company-name-'));
  vi.stubEnv('MADISON_COMPANY_DIR', folder);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

describe('shownCompanyName', () => {
  it('is the name that setup wrote', () => {
    withFile("workspace:\n  id: 'old-bikes'\n  name: 'Old Bikes'\n");
    expect(shownCompanyName()).toBe('Old Bikes');
  });

  it('is the name that the first-run page wrote, with the id of the example', () => {
    withFile("workspace:\n  id: acme\n  name: 'Nord Cycles'\n");
    expect(shownCompanyName()).toBe('Nord Cycles');
  });

  it('is the file as it is now, not as it was at the first call', () => {
    withFile('workspace:\n  id: acme\n  name: Acme Bikes\n');
    expect(shownCompanyName()).toBeNull();
    withFile("workspace:\n  id: acme\n  name: 'Nord Cycles'\n");
    expect(shownCompanyName()).toBe('Nord Cycles');
  });

  it('is nothing while the file has the example name, no name, or cannot be read', () => {
    withFile('workspace:\n  id: acme\n  name: Acme Bikes\n');
    expect(shownCompanyName()).toBeNull();
    withFile('workspace:\n  id: acme\n  name: acme bikes\n');
    expect(shownCompanyName()).toBeNull();
    withFile('workspace:\n  id: nord\n');
    expect(shownCompanyName()).toBeNull();
    writeFileSync(join(folder, 'madison.yaml'), 'workspace: [not, settings\n');
    expect(shownCompanyName()).toBeNull();
  });
});
