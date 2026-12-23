import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fake, usual } from './fake';

/** The checkout: the compose files and `company/` are here. COMPOSE_FILE comes from the workflow. */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * The suite empties the database, resets the company folder and runs `docker compose down -v`. The compose volumes are named
 * madison_* for every clone on a computer, so it wipes the Madison of any clone there. It belongs on a throwaway machine, as in CI.
 * Anywhere else it stops, unless E2E_ALLOW_DESTROY=1 says that all of that may be wiped. In both cases COMPOSE_FILE must name the
 * files of the suite (e2e/start.sh needs them too).
 */
if (process.env.GITHUB_ACTIONS !== 'true' && process.env.E2E_ALLOW_DESTROY !== '1') {
  throw new Error(
    'This suite wipes the data of every Madison on this computer (database, company folder, madison_* volumes). It runs in CI. To run it here, set E2E_ALLOW_DESTROY=1.',
  );
}
if (!(process.env.COMPOSE_FILE ?? '').includes('e2e/compose.yaml')) {
  throw new Error('COMPOSE_FILE must name the files of the suite, as in .github/workflows/e2e.yml (it ends with e2e/compose.yaml).');
}

export function compose(...args: string[]): string {
  return execFileSync('docker', ['compose', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 6 * 60_000,
  });
}

export const sql = (query: string) => compose('exec', '-T', 'postgres', 'psql', '-U', 'madison', '-d', 'madison', '-tAc', query).trim();

const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'safe.directory=*', '-C', resolve(ROOT, 'company'), ...args], { encoding: 'utf8' });

/** Every table of Madison, but not the record of its migrations. */
const EMPTY_DATABASE = `DO $$ DECLARE t text; BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT ILIKE '%migrat%' LOOP EXECUTE format('TRUNCATE TABLE %I CASCADE', t); END LOOP;
END $$`;

/** All services healthy, after a start or a restart. */
export const waitHealthy = () => compose('up', '-d', '--wait', '--wait-timeout', '240');

/**
 * The state of a new install, as it was when `e2e/start.sh` ended: the database empty, the company folder as setup made it, the
 * services started again (the web app keeps its wrong-key count and its settings in memory), and the fake Zernio API in its usual world.
 */
export async function freshMadison(scenario = usual()): Promise<void> {
  sql(EMPTY_DATABASE);
  const baseline = existsSync(resolve(ROOT, 'e2e/.baseline')) ? readFileSync(resolve(ROOT, 'e2e/.baseline'), 'utf8').trim() : null;
  if (baseline) {
    // company/ must be its own repository: the reset must never reach the checkout around it.
    if (git('rev-parse', '--show-toplevel').trim() !== realpathSync(resolve(ROOT, 'company')))
      throw new Error('company/ is not its own git repository');
    git('reset', '--hard', '-q', baseline);
    git('clean', '-fdq');
  }
  compose('restart', 'web', 'scheduler', 'agent');
  waitHealthy();
  await fake.reset();
  await fake.scenario(scenario);
}

/** Stops and starts the stack with its volumes kept. */
export function restartStack(): void {
  compose('down');
  waitHealthy();
}
