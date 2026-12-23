/**
 * Madison's own files as the agent of a cloud chat gets them: `defaults/`, fitted to its tools (own-files.json, which
 * apps/server/test/cloud-skills.test.ts makes and keeps true). Loaded only when it is asked for: they are about 260 KB of text.
 */
export async function ownFiles(): Promise<ReadonlyMap<string, string>> {
  const { default: files } = await import('./own-files.json');
  return new Map(Object.entries(files));
}
