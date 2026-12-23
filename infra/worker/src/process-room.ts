// The memory and the time of one Worker process, for what the hook (outbound.ts) holds and checks: request bodies and the pages that
// web_fetch reads. The platform can let one process serve many workspaces. So each workspace has a share of the room, no workspace alone
// takes the part of the others, and small things have a room beside it: a large chat never holds up a small call. Each workspace also has a
// budget for the time that the check of its bodies takes: while one is checked, the process does nothing else. A Worker lets no request wake
// another one, so a request that waits looks for itself.

const MB = 1024 * 1024;
/** What all requests of the process hold together. The memory of a process is 128 MB, and the check of one body needs a part of it. */
export const PROCESS_ROOM = 36 * MB;
/** A workspace that holds more than this leaves as much free for the others. */
export const LEFT_FOR_OTHERS = 12 * MB;
/** The most of one workspace: more than two of the largest model requests. */
export const WORKSPACE_ROOM = 24 * MB;
/** A thing up to this size is small: it may go over the room of the process, and over the share of its workspace, by this much. */
export const SMALL = 512 * 1024;
export const ROOM_FOR_SMALL = 4 * MB;
const SMALL_OF_WORKSPACE = MB;

/** The time that a check takes, about: this much for each MB, and for each 1,000 values. */
const MS_PER_MB = 7;
const MS_PER_1000_VALUES = 1;
/** A workspace may use this much time at once, in ms, */
export const WORK_AT_ONCE = 500;
/** and this much more each second. */
const WORK_PER_SECOND = 200;

const WAIT_MS = 10_000;
const LOOK_MS = 50;
/** A request says this often that it still holds its room. */
export const HELD_MS = 15_000;
/** Room that no request spoke of for this long is free again: one that the platform stops gives nothing back. */
const LOST_MS = 3 * HELD_MS;

/** A request that waits and has not looked for this long is gone. */
const GONE_MS = 2_000;
const MAX_GOT = 1_000;

/** `at`: when a request last spoke of it. */
type Thing = { workspace: string; bytes: number; at: number };

export class ProcessRoom {
  private readonly held = new Map<number, Thing>();
  /** What waits for room, in the order that it came. */
  private readonly waiting = new Set<Thing>();
  /** The last id that each workspace got for a thing that is not small: a small call changes nothing in the order. */
  private readonly got = new Map<string, number>();
  /** The time that is left to a workspace; one that is not here has all of it. */
  private readonly work = new Map<string, { left: number; at: number }>();
  private last = 0;
  private readonly now: () => number;
  private readonly waitMs: number;

  constructor(now: () => number = Date.now, waitMs: number = WAIT_MS) {
    this.now = now;
    this.waitMs = waitMs;
  }

  /** Room for this many bytes of the workspace: its id, to give it back. Null: none came free in time. */
  async take(workspace: string, bytes: number): Promise<number | null> {
    const one = { workspace, bytes, at: 0 };
    const id = await this.wait(() => {
      one.at = this.now();
      if (!this.fits(workspace, bytes) || this.othersFirst(one)) {
        this.waiting.add(one);
        return null;
      }
      this.last += 1;
      this.held.set(this.last, one);
      if (bytes > SMALL) {
        if (this.got.size > MAX_GOT) this.got.clear();
        this.got.set(workspace, this.last);
      }
      return this.last;
    });
    this.waiting.delete(one);
    return id;
  }

  /** This many bytes more for a thing that is held, for the objects that are made of it. 'never': more than one workspace gets. */
  async takeMore(id: number, bytes: number): Promise<true | 'never' | null> {
    const held = this.held.get(id);
    if (held && bytes > SMALL && held.bytes + bytes > WORKSPACE_ROOM) return 'never';
    return this.wait(() => {
      const one = this.held.get(id);
      if (!one) return true;
      if (!this.fits(one.workspace, bytes)) return null;
      one.bytes += bytes;
      one.at = this.now();
      return true;
    });
  }

  /** What is held is this large now. */
  keep(id: number, bytes: number): void {
    const one = this.held.get(id);
    if (one) one.bytes = bytes;
    this.still(id);
  }

  /** It is still held. */
  still(id: number): void {
    const one = this.held.get(id);
    if (one) one.at = this.now();
  }

  give(id: number): void {
    this.held.delete(id);
  }

  /** Waits until the workspace has time left for a check; false when it had none for long. */
  async turn(workspace: string): Promise<boolean> {
    return (await this.wait(() => (this.timeLeft(workspace) > 0 ? true : null))) !== null;
  }

  /** Counts the check of a body that comes now. More than what is left is taken from what comes next. */
  spend(workspace: string, bytes: number, values: number): void {
    const cost = (bytes / MB) * MS_PER_MB + (values / 1000) * MS_PER_1000_VALUES;
    this.work.set(workspace, { left: this.timeLeft(workspace) - cost, at: this.now() });
  }

  private timeLeft(workspace: string): number {
    const now = this.now();
    for (const [name, { left, at }] of this.work) if (left + ((now - at) / 1000) * WORK_PER_SECOND >= WORK_AT_ONCE) this.work.delete(name);
    const one = this.work.get(workspace);
    return one ? one.left + ((now - one.at) / 1000) * WORK_PER_SECOND : WORK_AT_ONCE;
  }

  private fits(workspace: string, bytes: number): boolean {
    const { all, own } = this.sums(workspace);
    if (bytes <= SMALL) return own + bytes <= WORKSPACE_ROOM + SMALL_OF_WORKSPACE && all + bytes <= PROCESS_ROOM + ROOM_FOR_SMALL;
    if (own + bytes <= LEFT_FOR_OTHERS) return all + bytes <= PROCESS_ROOM;
    return own + bytes <= WORKSPACE_ROOM && all + bytes <= PROCESS_ROOM - LEFT_FOR_OTHERS;
  }

  /**
   * Whether the next room is for another workspace: one that waits, holds little, and got its last room before this one did. Else those that
   * ask again and again would take all that comes free.
   */
  private othersFirst(one: Thing): boolean {
    if (one.bytes <= SMALL) return false;
    const mine = this.got.get(one.workspace) ?? 0;
    let before = true;
    for (const other of this.waiting) {
      if (other === one) before = false;
      else if (this.now() - other.at > GONE_MS) this.waiting.delete(other);
      else if (other.workspace !== one.workspace && other.bytes > SMALL) {
        const theirs = this.got.get(other.workspace) ?? 0;
        const first = theirs < mine || (theirs === mine && before);
        if (first && this.sums(other.workspace).own + other.bytes <= LEFT_FOR_OTHERS) return true;
      }
    }
    return false;
  }

  private sums(workspace: string): { all: number; own: number } {
    let all = 0;
    let own = 0;
    for (const [id, one] of this.held) {
      if (this.now() - one.at > LOST_MS) this.held.delete(id);
      else {
        all += one.bytes;
        if (one.workspace === workspace) own += one.bytes;
      }
    }
    return { all, own };
  }

  private async wait<T>(attempt: () => T | null): Promise<T | null> {
    for (let waited = 0; ; waited += LOOK_MS) {
      const got = attempt();
      if (got !== null || waited >= this.waitMs) return got;
      await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
    }
  }
}

/** The room of this process. */
export const processRoom = new ProcessRoom();
