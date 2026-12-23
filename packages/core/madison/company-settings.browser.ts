import type { CompanyConfig } from './company-schema.ts';

/** The browser has no file and no env, and loads no schema: it gets the defaults. */
export function readCompanySettings(_provided?: string): CompanyConfig | undefined {
  return undefined;
}

/** No file here, so nothing that can change. */
export const settingsStamp = (): string | null => null;
