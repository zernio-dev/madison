/** Whether an email is on the allow list. */
export type EmailRule = (email: string | null | undefined) => boolean;

/** The `allowedEmails` of `madison.yaml`: an address, or `@domain` for everyone on it. An empty list lets nobody in. */
export function onAllowList(entries: readonly string[]): EmailRule {
  return (email) => {
    const normalized = email?.trim().toLowerCase();
    if (!normalized) return false;
    const domain = normalized.slice(normalized.lastIndexOf('@'));
    return entries.some((entry) => entry === (entry.startsWith('@') ? domain : normalized));
  };
}
