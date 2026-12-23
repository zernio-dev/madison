/**
 * The limit of what a sandbox reads from its brain mount. Each storage request of it is one paid request of R2, and a loop in a
 * sandbox can send some hundred a second. The object counts (Workspace.takeBrainReads); the storage gateway (index.ts › S3Gateway)
 * takes a block of units from it at a time, so a copy of a big brain does not wait on the object for each file.
 */

import type { SandboxLane } from './sandbox-host.ts';

/** A run may use this many units. The copy of a brain of 5,000 files, the most of an import, takes about 20,000. */
export const BRAIN_READS_PER_RUN = 60_000;
/** All runs of a workspace may use this many in one UTC day. */
export const BRAIN_READS_PER_DAY = 1_000_000;
/** The units that the gateway takes at once. */
export const BRAIN_READS_BLOCK = 200;
/** A list of files costs about 12 times a read (R2's class A and class B requests). */
const LIST_UNITS = 12;

/** Only the read of one object names a file and has no query: any other request, also of the bucket alone, counts as a list. */
export const brainReadUnits = (url: string): number => {
  const { search, pathname } = new URL(url);
  return search === '' && /^\/[^/]+\/[^/]/.test(pathname) ? 1 : LIST_UNITS;
};

/** The workspace of a mount's prefix (`ws/<id>/brain/`, packages/core/madison/brain/store/mount.ts); null for another prefix. */
export const workspaceOfMount = (prefix: string | undefined): string | null => /^ws\/([^/]+)\/brain\/?$/.exec(prefix ?? '')?.[1] ?? null;

/** The sandbox that reads: the workspace object's own container, or one in another object. */
export type BrainReader = 'own' | SandboxLane;

/** What the gateway took from the objects and did not use yet, by sandbox (`key`), in the memory of its isolate. */
export class BrainReadBlocks {
  private readonly left = new Map<string, number>();

  /** Whether the request may go; `ask` takes up to that many units from the workspace's object, and says how many it gave. */
  async take(key: string, units: number, ask: (units: number) => Promise<number>): Promise<boolean> {
    // Counted before the wait, and what the object gives is added after it: requests that wait together do not use the same units.
    if ((this.left.get(key) ?? 0) < units) {
      const given = await ask(BRAIN_READS_BLOCK);
      this.left.set(key, (this.left.get(key) ?? 0) + given);
    }
    const left = this.left.get(key) ?? 0;
    if (left < units) return false;
    if (left === units) this.left.delete(key);
    else this.left.set(key, left - units);
    return true;
  }
}
