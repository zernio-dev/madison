import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getTableName, type Table } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { rotationReport, workspaceIds } from './rotate-keys';

/** The name of an older key of a rotation, built here: a scan for keys reads a written name after a key's name as a value. */
const older = (n: number): string => `MADISON_SECRET_KEY_V${n}`;

vi.mock('@madison/core/madison/active-workspace', () => ({ activeWorkspaceId: () => 'install' }));

const done = { workspaceId: 'acme', resealed: ['zernio-api-key'], current: ['openai-api-key'], unreadable: [], changed: [] };
const clean = { ...done, resealed: [], current: ['openai-api-key', 'zernio-api-key'] };

describe('the rotation report', () => {
  it('says what a dry run would do, and that it wrote nothing', () => {
    expect(rotationReport([done], [older(1)], { dryRun: true })).toEqual([
      'acme: 1 to seal again, 1 current',
      'Dry run, nothing written. To write: pnpm rotate-keys --apply',
    ]);
  });

  it('asks for a second dry run after --apply, and never names a key to remove then', () => {
    const lines = rotationReport([done], [older(1)], { dryRun: false });
    expect(lines.at(-1)).toBe('Now run the dry run again (pnpm rotate-keys): remove an older key only when it finds nothing to seal again');
    expect(lines.join('\n')).not.toContain('can be removed');
  });

  it('names the older keys that can go only from a dry run that finds nothing left', () => {
    expect(rotationReport([clean], [older(1)], { dryRun: true }).at(-1)).toBe(
      `Every stored key is sealed with MADISON_SECRET_KEY: ${older(1)} can be removed`,
    );
  });

  it('names a row that changed meanwhile, and does not call the rotation done', () => {
    const lines = rotationReport([{ ...done, resealed: [], changed: ['zernio-api-key'] }], [older(1)], { dryRun: false });
    expect(lines[0]).toBe('acme: 0 sealed again, 1 current, 1 changed meanwhile (zernio-api-key)');
    expect(lines.join('\n')).not.toContain('can be removed');
  });

  it('keeps the older keys while a key does not open, and names that key only', () => {
    const lines = rotationReport([{ ...clean, unreadable: ['anthropic-api-key'] }], [older(1)], { dryRun: true });
    expect(lines).toEqual([
      'acme: 0 to seal again, 2 current, 1 that do not open (anthropic-api-key)',
      'Some keys do not open with the keys set: keep every older key until a person stores those keys again, or deletes those rows',
    ]);
  });
});

describe('the workspaces a rotation covers', () => {
  /** A database with these workspaces and these `workspace_id`s in madison_secrets. */
  const fakeDb = (workspaces: string[], secretIds: string[]) =>
    ({
      select: () => ({
        from: (table: Table) => ({
          orderBy: async () => {
            if (getTableName(table) !== 'madison_workspaces') throw new Error(`no table ${getTableName(table)}`);
            return workspaces.map((id) => ({ id }));
          },
          // One row per workspace_id of madison_secrets.
          groupBy: () => ({
            orderBy: async () => {
              if (getTableName(table) !== 'madison_secrets') throw new Error(`no table ${getTableName(table)}`);
              return secretIds.map((workspaceId) => ({ workspaceId }));
            },
          }),
        }),
      }),
    }) as never;

  it('self-hosted: its workspace and every earlier workspace id that holds keys', async () => {
    expect(await workspaceIds({}, fakeDb([], ['old-folder', 'install']))).toEqual(['install', 'old-folder']);
    expect(await workspaceIds({}, fakeDb([], []))).toEqual(['install']);
    // The row of scripts/new-owner that is of no folder.
    expect(await workspaceIds({}, fakeDb([], ['*', 'install']))).toEqual(['install']);
  });

  it('cloud: every workspace', async () => {
    expect(await workspaceIds({ MADISON_MODE: 'cloud' }, fakeDb(['acme', 'gone'], ['acme']))).toEqual(['acme', 'gone']);
  });
});

describe('the command', () => {
  it('starts as a person starts it, and does nothing for a word that it does not know', () => {
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', 'tsx', 'src/rotate-keys.ts', 'another-word'], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      encoding: 'utf8',
    });
    expect(stderr).toContain('Unknown argument another-word: only --apply and --dry-run. Nothing was written');
    expect(stdout).toBe('');
    expect(status).toBe(1);
  }, 30_000);
});
