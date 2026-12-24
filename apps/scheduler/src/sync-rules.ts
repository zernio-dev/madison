/**
 * Keeps Madison's rules in Zernio equal to packages/core/madison/rules/definitions.ts, on every enabled ad account. A person runs it
 * after a change of the definitions or of the thresholds in madison.yaml:
 *
 *   pnpm sync-rules                 # a dry run: prints the steps and writes nothing
 *   pnpm sync-rules --apply         # does them
 *
 * Only `--apply` writes. `--dry-run` wins over it. Any other argument stops the run before anything is written.
 *
 * A person may have changed or paused a rule of Madison's in the Rules page or in Zernio. Before `--apply` writes over such a rule
 * (one whose body differs, or one that it turns off), it lists them and asks. Answer `y` to write them; any other answer leaves them as
 * they are, and the rest is made. `--yes` answers `y` for a script. Without a terminal and without `--yes` it writes none of them over, says so, and goes on.
 *
 * It needs DATABASE_URL (the ids of Madison's rules are there) and a Zernio API key of the team that owns the ad accounts. To write,
 * that is ZERNIO_RULES_API_KEY. It has its own name, so the scheduler's key (ZERNIO_API_KEY) can stay read only. A dry run
 * takes that one too. With neither of them, it takes the key that a person typed in the web app of a self-hosted Madison.
 *
 * After `--apply` it marks a failed try of the set-up page (madison_rules_setup) on each ad account as ready: the rules are made now.
 */
import { spawnSync } from 'node:child_process';
import { askBeforeRewrite } from './ask-before-rewrite';
import { readStoredZernioKey } from '@madison/core/madison/secrets/zernio-key';
import { isMissingTable } from '@madison/core/madison/repositories/own-rules.repository';
import { markRulesReady } from '@madison/core/madison/repositories/rules-setup.repository';
import { UnconfirmedRuleError } from '@madison/core/madison/services/create-own-rule';
import { syncAccountRules } from '@madison/core/madison/services/sync-rules';
import type { MadisonDb } from '@madison/core/madison/types';
import { type ZernioApi, envZernioKey, zernioApiFromEnv } from '@madison/core/zernio-api/client';
import { enabledAccounts } from './run-scheduled';
import { withPgDb } from './shared/pg-db';

/** A checkout behind main would write its older definitions over the live rules, and disable the rules added since. */
function assertCheckoutHasMain({ dryRun }: { dryRun: boolean }): void {
  const git = (args: string[]) => spawnSync('git', args, { stdio: ['ignore', 'ignore', 'inherit'] }).status;
  if (git(['rev-parse', '--git-dir']) !== 0) return; // an image has no checkout: its definitions are the ones of its version
  if (git(['fetch', '--quiet', 'origin', 'main']) !== 0)
    throw new Error('Could not fetch origin/main to check that this checkout is current');
  if (git(['merge-base', '--is-ancestor', 'origin/main', 'HEAD']) === 0) return;
  const message = 'This checkout is behind origin/main: pull main first, or its definitions overwrite the live rules';
  if (!dryRun) throw new Error(message);
  console.warn(`Warning: ${message}`);
}

/** In a dry run nothing can write, whatever the sync does: the client refuses every call that is not a GET, and the database every query that is not a select. */
function readOnly({ api, db }: { api: ZernioApi; db: MadisonDb }): { api: ZernioApi; db: MadisonDb } {
  const refuse = (call: string) => Promise.reject(new Error(`A dry run does not write to Zernio: ${call}`));
  const refuseQuery = () => {
    throw new Error("A dry run does not write to Madison's database");
  };
  return {
    api: {
      get: api.get,
      post: (path) => refuse(`POST ${path}`),
      request: (call) => (call.method === 'GET' ? api.request(call) : refuse(`${call.method} ${call.path}`)),
    },
    db: Object.assign(Object.create(db) as MadisonDb, {
      insert: refuseQuery,
      update: refuseQuery,
      delete: refuseQuery,
      transaction: refuseQuery,
      execute: refuseQuery,
      with: refuseQuery,
    }),
  };
}

async function apiKeyOf({ dryRun, connectionString }: { dryRun: boolean; connectionString: string }): Promise<string> {
  const key = process.env.ZERNIO_RULES_API_KEY || (dryRun ? envZernioKey(process.env) : undefined);
  if (key) return key;
  // Null when the settings have a key: then a write needs ZERNIO_RULES_API_KEY.
  const typed = await withPgDb({ connectionString, applicationName: 'madison-sync-rules' }, (db) => readStoredZernioKey(() => db));
  if (typed) return typed;
  // A key in the settings wins over a typed one, so typing one does not help then.
  const orType = envZernioKey(process.env)
    ? ''
    : '. Or type a key in Settings of the web app: none is stored, or the stored one cannot be read';
  throw new Error(
    `${
      dryRun
        ? "Set ZERNIO_API_KEY or ZERNIO_RULES_API_KEY: a Zernio API key of the ad accounts' owner team"
        : "ZERNIO_RULES_API_KEY is not set: a Zernio API key that may write, of the ad accounts' owner team"
    }${orType}`,
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => !['--apply', '--dry-run', '--yes'].includes(arg));
  if (unknown.length > 0) throw new Error(`Unknown argument ${unknown.join(' ')}: only --apply, --dry-run and --yes. Nothing was written`);
  // Before the key and the database: with no ad account there is nothing to sync, and nothing to ask for.
  if (enabledAccounts().length === 0) {
    console.log(
      'No ad account is chosen, or none is switched on, so there are no rules to sync. Choose one on the set-up page, then run this again. Nothing was written.',
    );
    return;
  }
  const dryRun = !args.includes('--apply') || args.includes('--dry-run');
  const { DATABASE_URL: connectionString, ZERNIO_URL } = process.env;
  if (!connectionString) throw new Error("DATABASE_URL is not set: Madison's database holds the ids of its rules");
  const api = zernioApiFromEnv({ ZERNIO_STAFF_API_KEY: await apiKeyOf({ dryRun, connectionString }), ZERNIO_URL });
  assertCheckoutHasMain({ dryRun });
  await withPgDb({ connectionString, applicationName: 'madison-sync-rules' }, async (db) => {
    const access = dryRun ? readOnly({ api, db }) : { api, db };
    const confirmRewrite = args.includes('--yes') ? undefined : (lines: string[]) => askBeforeRewrite(lines);
    for (const config of enabledAccounts()) {
      await syncAccountRules({ config, ...access, dryRun, log: console.log, confirmRewrite });
      // The set-up page stops saying that the rules of this ad account are not made.
      if (!dryRun)
        await markRulesReady(db, { ...config, now: new Date() }).catch((error: unknown) => {
          if (!isMissingTable(error)) console.warn(`The state of Madison's rules on the set-up page is not changed: ${String(error)}`);
        });
    }
  });
  if (dryRun) console.log('Dry run, nothing written. To write: pnpm sync-rules --apply');
}

main().catch((error: unknown) => {
  console.error(error);
  if (error instanceof UnconfirmedRuleError) console.error('If a new one is there, turn it off in Zernio first.');
  process.exitCode = 1;
});
