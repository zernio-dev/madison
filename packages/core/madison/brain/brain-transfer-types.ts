// Client-safe: no node imports. What the export and the import of the company brain pass between the page, the web app's
// routes (`/api/brain/export`, `/api/brain/import`) and madison-agentd, which reads and writes the folder.
import { z } from 'zod';

/** The biggest zip that an import takes (madison-agentd's own limit, apps/server/src/zip.ts). */
export const MAX_BRAIN_ZIP_BYTES = 50 * 1024 * 1024;

/** Merge: add and update, keep the rest. Replace: the folder becomes the zip (madison.yaml, hidden and git-ignored files stay). */
export type BrainImportMode = 'merge' | 'replace';

export const importPlanSchema = z.object({
  /** The files that the import takes from the zip. */
  files: z.number().int().nonnegative(),
  added: z.array(z.string()),
  changed: z.array(z.string()),
  unchanged: z.number().int().nonnegative(),
  /** What Replace removes. Merge keeps them. */
  removed: z.array(z.string()),
  /** Entries of the zip that are left out: hidden ones (`.git`, `.env`), `__MACOSX`, and what git ignores in the folder. */
  skipped: z.array(z.string()),
  /** The id stays the one of this Madison. `zipId`: the zip has another one, which is not taken. */
  workspace: z.object({ id: z.string(), zipId: z.string().nullable(), name: z.string().nullable(), zipName: z.string().nullable() }),
  /** Why only Replace can take the zip, or null. */
  mergeConflict: z.string().nullable(),
  /** The madison.yaml that the import writes; null when the zip has none (the one here stays). */
  settings: z.string().nullable(),
  /** Pass it back to import: the import is done only while the zip and the brain are as the preview saw them. */
  token: z.string(),
});
export type ImportPlan = z.infer<typeof importPlanSchema>;

export const importResultSchema = z.object({
  /** The commit in the company folder (undo it with `git revert`); null when nothing changed. */
  commit: z.string().nullable(),
  added: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  /** madison.yaml changed: Madison reads it at its start. */
  settingsChanged: z.boolean(),
});
export type ImportResult = z.infer<typeof importResultSchema>;

export const undoResultSchema = z.object({
  /** The commit that takes the import back. */
  commit: z.string(),
  /** madison.yaml changed back: Madison reads it at its start. */
  settingsChanged: z.boolean(),
});
export type UndoResult = z.infer<typeof undoResultSchema>;

/** The preview as the page gets it: the settings text stays on the server. */
export type BrainImportPreview = Omit<ImportPlan, 'settings'>;
