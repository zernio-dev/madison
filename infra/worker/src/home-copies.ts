// The saved HOMEs of a workspace's chats as the brain bucket has them: one object `<id>.tar.zst` each, which DirectoryBackup
// (@cloudflare/sandbox) wrote with the id of its chat as the custom metadata `name`.

import { homesPrefix } from './config.ts';
import type { BackupRecord, HomeCopies, StoredCopy } from './ports.ts';

type Page = {
  objects: { key: string; size: number; uploaded: Date; customMetadata?: Record<string, string> }[];
  truncated: boolean;
  cursor?: string;
};
type Bucket = { list(options: { prefix: string; include: ['customMetadata']; cursor?: string }): Promise<Page> };

/** A DirectoryBackup (its record is the same thing, by another type) as the workspace object uses it. */
export const homeCopies = <R extends BackupRecord>(backup: {
  intercept(): Promise<void>;
  backup: HomeCopies['backup'];
  restore(record: R, options?: { dir?: string; signal?: AbortSignal }): Promise<void>;
}): HomeCopies => ({
  intercept: () => backup.intercept(),
  backup: (options) => backup.backup(options),
  restore: (record, options) => backup.restore(record as R, options),
});

const COPY = /^([0-9a-f-]{36})\.tar\.zst$/;

export async function listHomes(bucket: Bucket, workspaceId: string): Promise<StoredCopy[]> {
  const prefix = homesPrefix(workspaceId);
  const copies: StoredCopy[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, include: ['customMetadata'], ...(cursor ? { cursor } : {}) });
    for (const { key, size, uploaded, customMetadata } of page.objects) {
      const id = COPY.exec(key.slice(prefix.length))?.[1];
      if (id) copies.push({ id, size, at: uploaded.getTime(), ...(customMetadata?.name ? { name: customMetadata.name } : {}) });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return copies;
}
