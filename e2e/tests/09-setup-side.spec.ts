import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { usual } from '../lib/fake';
import { compose, freshMadison, ROOT } from '../lib/stack';
import { signedIn } from '../lib/ui';

// What a second `scripts/setup` does, as seen from the running Madison and from the files. scripts/setup.test.mjs tests setup itself; this is what a person meets.
test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  await freshMadison(usual());
});

const digest = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const noStart = () => (readFileSync(join(ROOT, 'scripts/setup'), 'utf8').includes('--no-start') ? ['--no-start'] : []);

/** `scripts/setup --yes` in a folder: its output (both streams) and whether it stopped. */
function runSetup(folder: string, env: Record<string, string> = {}): { output: string; ok: boolean } {
  try {
    const stdout = execFileSync(join(folder, 'scripts/setup'), ['--yes', ...noStart()], {
      cwd: folder,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, COMPOSE_FILE: '', CLAUDE_CODE_OAUTH_TOKEN: '', MADISON_COMPANY_NAME: 'Example Co', ...env },
    });
    return { output: stdout, ok: true };
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string };
    return { output: `${failed.stdout ?? ''}${failed.stderr ?? ''}`, ok: false };
  }
}

const clone = () => {
  const folder = join(mkdtempSync(join(tmpdir(), 'madison-clone-')), 'madison');
  execFileSync('git', ['clone', '-q', ROOT, folder]);
  return folder;
};

test('setup run twice in the same folder changes no secret and no file, and Madison still lets the owner in', async ({ page }) => {
  const env = join(ROOT, '.env');
  const company = join(ROOT, 'company/madison.yaml');
  const head = () =>
    execFileSync('git', ['-c', 'safe.directory=*', '-C', join(ROOT, 'company'), 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  const before = [digest(env), digest(company), head()];
  const { output, ok } = runSetup(ROOT);
  expect(ok, output).toBe(true);
  expect(output).not.toMatch(/Stopped:.*(password|delete)/i);
  expect([digest(env), digest(company), head()]).toEqual(before);
  await signedIn(page);
});

test('a new clone next to the data of an earlier Madison: setup stops, says why, and deletes nothing', async () => {
  const folder = clone();
  const { output, ok } = runSetup(folder);
  expect(ok, output).toBe(false);
  expect(output).toMatch(/earlier Madison/);
  expect(output).toMatch(/never deletes/);
  // .env is made from .env.example first, with no secret in it: a password here would lock the person out of the old database.
  const written = existsSync(join(folder, '.env')) ? readFileSync(join(folder, '.env'), 'utf8') : '';
  expect(written, 'setup made a database password next to old data').not.toMatch(/^MADISON_POSTGRES_PASSWORD=.+/m);
  // The volume is still there.
  expect(execFileSync('docker', ['volume', 'ls', '--format', '{{.Name}}'], { encoding: 'utf8' })).toContain('madison_postgres');
});

test('with port 3000 in use, a new clone does not pick it', async () => {
  // The running Madison goes, with its data: a new computer has none, and its port 3000 is taken by another program.
  compose('down', '-v');
  const busy = createServer();
  await new Promise<void>((resolve, reject) => {
    busy.once('error', reject);
    busy.listen(3000, '127.0.0.1', resolve);
  });
  try {
    const folder = clone();
    const { output, ok } = runSetup(folder);
    console.log(`setup in the clone said:\n${output}`);
    const env = existsSync(join(folder, '.env')) ? readFileSync(join(folder, '.env'), 'utf8') : '';
    const port = /^MADISON_PORT=(\d+)$/m.exec(env)?.[1];
    expect(ok, output).toBe(true);
    // Setup writes MADISON_PORT only when the default is not used.
    expect(port, `The clone has port ${port} and setup said: ${output.slice(-600)}`).toMatch(/^(?!3000$)\d+$/);
  } finally {
    busy.close();
  }
});
