import { readCompanySettings, settingsStamp } from '#company-settings';
import { DEFAULT_SCHEDULES, DEFAULT_WORKSPACE_ID } from './company-defaults.ts';
import type { CompanyConfig } from './company-schema.ts';

/**
 * The one reader of a company's settings. Sources, in order:
 *  1. `madison.yaml` in `MADISON_COMPANY_DIR` (default `company/` at the clone's root);
 *  2. `MADISON_COMPANY_CONFIG`, the same settings as JSON, from `process.env` or from `provideCompanyConfig`;
 *  3. nothing: company-defaults.ts, and the accounts of config.ts.
 * An unknown key or a wrong value throws and names the key.
 *
 * `#company-settings` (packages/core/package.json › imports) is company-settings.ts in Node, and a version without the
 * file in a runtime with no disk (`workerd`). The browser's version reads nothing, so there this is always 3: a client component gets
 * what it needs from the server. Its imports keep the `.ts`, so plain `node` can run it too.
 */
let provided: string | undefined;
let current: CompanyConfig | undefined;
/** The `madison.yaml` that `current` was read from. */
let stamp: string | null = null;

const readSettings = (): CompanyConfig =>
  readCompanySettings(provided) ?? { workspace: { id: DEFAULT_WORKSPACE_ID }, schedules: DEFAULT_SCHEDULES };

/**
 * Hands over the JSON of `MADISON_COMPANY_CONFIG` where `process.env` does not have it. The
 * constants of schedule.ts are filled when that module loads, so call it in a module the entry imports before any
 * other: a later call throws. An unset value changes nothing.
 */
export function provideCompanyConfig(json: string | undefined): void {
  if (!json) return;
  if (current) throw new Error('provideCompanyConfig ran after the company settings were read: import its caller first');
  provided = json;
}

/** The company's settings: read once, and again only by `reloadCompanyConfig`. */
export function companyConfig(): CompanyConfig {
  if (!current) {
    stamp = settingsStamp();
    current = readSettings();
  }
  return current;
}

/**
 * Reads `madison.yaml` again when it changed, and says whether it did. A wrong file throws, once, and the settings before
 * it stay. Only `refreshAccounts` of config.ts calls it: the other constants keep what they had at the start.
 */
export function reloadCompanyConfig(): boolean {
  if (!current) return false;
  const now = settingsStamp();
  if (now === null || now === stamp) return false;
  stamp = now;
  current = readSettings();
  return true;
}
