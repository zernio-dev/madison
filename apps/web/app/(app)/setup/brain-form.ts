/** What the person typed, for this tab: it stays when they change the choice, start over or reload the page. No key is in it. */
export type Typed = { brand?: string; website?: string };
const TYPED = 'madison-brain-form';

export function typedBefore(): Typed {
  try {
    const { brand, website } = JSON.parse(sessionStorage.getItem(TYPED) ?? '{}') as Record<string, unknown>;
    return { ...(typeof brand === 'string' && { brand }), ...(typeof website === 'string' && { website }) };
  } catch {
    return {};
  }
}

export function keepTyped(typed: Typed): void {
  try {
    sessionStorage.setItem(TYPED, JSON.stringify(typed));
  } catch {
    // A browser that stores nothing: the fields still stay while the page is open.
  }
}

/** At sign-out: the next person of this tab, or the next workspace, starts with empty fields. */
export function forgetTyped(): void {
  try {
    sessionStorage.removeItem(TYPED);
  } catch {
    // Nothing was stored.
  }
}
