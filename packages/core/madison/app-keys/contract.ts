import { z } from 'zod';

// Client-safe: what the panel "Connect an app" of Settings and its routes pass between them.

export const APP_KEY_NAME_MAX = 40;
export const APP_KEYS_MAX = 20;

export const newAppKeySchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: 'Give it a name' })
    .max(APP_KEY_NAME_MAX, { error: `The name can have at most ${APP_KEY_NAME_MAX} characters` })
    .regex(/^\P{Cc}*$/u, { error: 'The name must be one line of text' }),
});

/** A key as the list shows it. No answer after the first one has the key. */
export interface AppKeyView {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface NewAppKey {
  /** The key itself: shown now, and never again. */
  key: string;
  view: AppKeyView;
}
