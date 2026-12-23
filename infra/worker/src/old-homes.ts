// The HOME that all chats of a workspace shared before each chat had its own (`ws/<id>/sessions/`). No run reads it, but it holds people's
// chats, and to delete it cannot be taken back. So this is the only code that deletes it, and only with the switch DELETE_OLD_SHARED_HOMES.
// The delete of a whole workspace, which its owner confirms, takes it too (core's workspace-exit/delete.ts).

type Bucket = {
  list(options: { prefix: string; limit?: number }): Promise<{ objects: { key: string }[] }>;
  delete(keys: string[]): Promise<void>;
};

/** The var DELETE_OLD_SHARED_HOMES: only exactly `on` deletes. Missing, empty or typed another way is off. */
export const deletesOldHomes = (value: string | undefined): boolean => value === 'on';

const oldHomesPrefix = (workspaceId: string): string => `ws/${workspaceId}/sessions/`;

/** The most list pages (1000 files each) in one call: the rest goes the next day. */
const MAX_PAGES = 10;

/** `done`: no file is left. With the switch off nothing is even listed. */
export async function deleteOldHomes(
  bucket: Bucket,
  workspaceId: string,
  on: boolean,
): Promise<{ on: boolean; deleted: number; done: boolean }> {
  let deleted = 0;
  if (!on) return { on, deleted, done: false };
  for (let page = 0; page < MAX_PAGES; page++) {
    const { objects } = await bucket.list({ prefix: oldHomesPrefix(workspaceId) });
    if (objects.length === 0) return { on, deleted, done: true };
    await bucket.delete(objects.map(({ key }) => key));
    deleted += objects.length;
  }
  return { on, deleted, done: false };
}
