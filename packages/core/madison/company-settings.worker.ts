import { parseCompanyConfig, type CompanyConfig } from './company-schema.ts';

const JSON_SOURCE = 'MADISON_COMPANY_CONFIG';

/** The settings as JSON: the ones a caller provided, or else those of `process.env`. A runtime with no disk has only these. */
export function readCompanySettings(provided?: string): CompanyConfig | undefined {
  const json = provided ?? (typeof process === 'undefined' ? undefined : process.env?.[JSON_SOURCE]);
  if (!json) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error(`${JSON_SOURCE} is not valid JSON`);
  }
  return parseCompanyConfig({ raw, source: JSON_SOURCE });
}

/** No file here, so nothing that can change. */
export const settingsStamp = (): string | null => null;
