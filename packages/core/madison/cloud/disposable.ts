import disposableDomains from './disposable-domains.json';

const DISPOSABLE = new Set<string>(disposableDomains);

/**
 * Whether an address is at a disposable email domain (`disposable-domains.json`, from the CC0 list of the
 * disposable-email-domains project), or at a subdomain of one. An address with no domain counts as disposable: it
 * cannot be checked. The cloud sign-up refuses these (sign-up.ts).
 */
export function isDisposableEmail(email: string): boolean {
  const at = email.lastIndexOf('@');
  if (at < 0) return true;
  const labels = email
    .slice(at + 1)
    .trim()
    .toLowerCase()
    .replace(/\.$/, '')
    .split('.');
  if (labels.some((label) => !label)) return true;
  for (let start = 0; start < labels.length - 1; start++) if (DISPOSABLE.has(labels.slice(start).join('.'))) return true;
  return false;
}
