import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { parseCompanyConfig, type CompanyConfig } from './company-schema.ts';
import { readCompanySettings as readJson } from './company-settings.worker.ts';

const FILE_NAME = 'madison.yaml';

/** The clone's root, from any of its folders (pnpm runs a workspace's script inside that workspace); elsewhere, the working directory. */
function cloneRoot(): string {
  const start = process.cwd();
  for (let folder = start; ; folder = dirname(folder)) {
    if (existsSync(join(/* turbopackIgnore: true */ folder, 'packages', 'core', 'package.json'))) return folder;
    if (folder === dirname(folder)) return start;
  }
}

const settingsFile = (): string => join(resolve(cloneRoot(), process.env.MADISON_COMPANY_DIR || 'company'), FILE_NAME);

/** Changes when `madison.yaml` does; null with no such file. */
export function settingsStamp(): string | null {
  const stats = statSync(/* turbopackIgnore: true */ settingsFile(), { throwIfNoEntry: false });
  return stats ? `${stats.mtimeMs}:${stats.size}:${stats.ino}` : null;
}

/**
 * `madison.yaml` in `MADISON_COMPANY_DIR`, or in `company/` at the clone's root; without it, the settings as JSON;
 * undefined with neither. A relative `MADISON_COMPANY_DIR` starts at the clone's root too.
 */
export function readCompanySettings(provided?: string): CompanyConfig | undefined {
  const named = process.env.MADISON_COMPANY_DIR;
  const folder = resolve(cloneRoot(), named || 'company');
  const source = join(folder, FILE_NAME);
  if (!existsSync(/* turbopackIgnore: true */ source)) {
    const fromJson = readJson(provided);
    // A company folder with no settings is a mistake (madison.yml, say), unless the settings come as JSON.
    if (!fromJson && (named || existsSync(/* turbopackIgnore: true */ folder)))
      throw new Error(`The company folder has no settings: there is no ${source}`);
    return fromJson;
  }
  const text = readFileSync(/* turbopackIgnore: true */ source, 'utf8');
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (error) {
    throw new Error(`${source} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  return parseCompanyConfig({ raw, source });
}
