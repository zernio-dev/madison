/**
 * What one person keeps in this browser about the chats: their folders and pins, and what they have seen. It is stored under their own
 * id, so the next person who logs in here does not see it.
 */
const mine = (key: string, userId: string) => `${key}.${userId}`;

/**
 * Null when nothing is stored. Throws when the browser refuses storage. A value kept with no person becomes the one of the first person
 * who opens the chat and has none.
 */
export function readOfViewer(key: string, userId: string): string | null {
  const kept = window.localStorage.getItem(mine(key, userId));
  if (kept !== null) return kept;
  const older = window.localStorage.getItem(key);
  if (older === null) return null;
  window.localStorage.setItem(mine(key, userId), older);
  window.localStorage.removeItem(key);
  return older;
}

/** A browser that refuses storage still keeps the value for this visit, in the state of the page. */
export function keepForViewer(key: string, userId: string, value: unknown): void {
  try {
    window.localStorage.setItem(mine(key, userId), JSON.stringify(value));
  } catch {
    // Kept for this visit.
  }
}
