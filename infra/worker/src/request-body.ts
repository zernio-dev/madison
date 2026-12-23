// The bodies that a sandbox sends to the hook (outbound.ts). The hook holds a body whole to check it, in the memory of a Worker that other
// requests use too. So each run has room for a set number of large bodies and of their bytes: one that finds no room waits before it is
// read. And a body is counted, as bytes, before it becomes objects: many small values take much more memory than their text. The room of the
// process, for all runs that it serves, is in process-room.ts.

import { HELD_MS, type ProcessRoom, processRoom } from './process-room.ts';

/** A body up to this size and with up to this many values needs no room of its own: the run's share of requests (request-rate.ts) holds their number. */
export const SMALL_BODY = 64 * 1024;
export const SMALL_VALUES = 5_000;
/** The large bodies of one run at the same time: its own turn, and the agents that it starts beside it. */
export const MAX_LARGE_BODIES = 16;
/** Their bytes together: two of the largest model requests. */
const MAX_BODIES_BYTES = 20 * 1024 * 1024;
/** A body waits this long for room, and is read in this time. */
const BODY_WAIT_MS = 20_000;
const BODY_READ_MS = 30_000;
/** Room that nobody gave back (its Worker ended) is free again after this long. */
const LOST_MS = 5 * 60_000;

/** The values of one body (each item and each field), and how deep they go. A full context of 1,000,000 tokens has far fewer. */
export const MAX_BODY_VALUES = 250_000;
const MAX_BODY_DEPTH = 500;
/** The most memory of one value as an object, beside its text; a text takes up to two bytes for each of its own. */
const VALUE_BYTES = 64;

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const [OPEN_LIST, CLOSE_LIST, OPEN_OBJECT, CLOSE_OBJECT] = [0x5b, 0x5d, 0x7b, 0x7d];

/** How many values the JSON in `bytes` has; Infinity when they are too many, or go too deep, to be parsed here. Nothing is built for it. Text that is not JSON is for the parser to refuse. */
export function countValues(bytes: Uint8Array): number {
  let values = 1;
  let depth = 0;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    if (byte === QUOTE) {
      // To the end of the text: the next quote that no backslash takes.
      for (;;) {
        i = bytes.indexOf(QUOTE, i + 1);
        if (i < 0) return values;
        let slashes = 0;
        while (bytes[i - 1 - slashes] === BACKSLASH) slashes++;
        if (slashes % 2 === 0) break;
      }
    } else if (byte === COMMA) values++;
    else if (byte === OPEN_LIST || byte === OPEN_OBJECT) {
      values++;
      depth++;
    } else if (byte === CLOSE_LIST || byte === CLOSE_OBJECT) depth--;
    if (values > MAX_BODY_VALUES || depth > MAX_BODY_DEPTH) return Infinity;
  }
  return values;
}

type Waiting = { bytes: number; take: (id: number | null) => void };

/** The room of one run, in the memory of the workspace's object. */
export class BodyRoom {
  private readonly held = new Map<number, { bytes: number; at: number }>();
  private readonly waiting: Waiting[] = [];
  private last = 0;
  private readonly now: () => number;
  private readonly waitMs: number;

  constructor(now: () => number, waitMs: number = BODY_WAIT_MS) {
    this.now = now;
    this.waitMs = waitMs;
  }

  /** Room for one body, in the order they came; its id, to give it back. Null: none came free in time. */
  take(bytes: number): Promise<number | null> {
    for (const [id, { at }] of this.held) if (this.now() - at > LOST_MS) this.held.delete(id);
    if (this.waiting.length === 0 && this.fits(bytes)) return Promise.resolve(this.hold(bytes));
    return new Promise((resolve) => {
      const entry: Waiting = {
        bytes,
        take: (id) => {
          clearTimeout(timer);
          resolve(id);
        },
      };
      const timer = setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(entry), 1);
        resolve(null);
        // A smaller one may stand behind it.
        this.next();
      }, this.waitMs);
      this.waiting.push(entry);
    });
  }

  /** Gives room back; `kept`: all but these bytes, for a body larger than SMALL_BODY. */
  give(id: number, kept = 0): void {
    const one = this.held.get(id);
    if (!one) return;
    if (kept > SMALL_BODY) one.bytes = Math.min(one.bytes, kept);
    else this.held.delete(id);
    this.next();
  }

  private next(): void {
    while (this.waiting[0] && this.fits(this.waiting[0].bytes)) {
      const { bytes, take } = this.waiting.shift()!;
      take(this.hold(bytes));
    }
  }

  private fits(bytes: number): boolean {
    let sum = bytes;
    for (const one of this.held.values()) sum += one.bytes;
    return this.held.size < MAX_LARGE_BODIES && sum <= MAX_BODIES_BYTES;
  }

  private hold(bytes: number): number {
    this.last += 1;
    this.held.set(this.last, { bytes, at: this.now() });
    return this.last;
  }
}

/** The part of the workspace's object that gives a run room for its bodies. */
export type BodyHost = {
  holdBody(token: string, bytes: number): Promise<number | 'no room' | null>;
  /** Gives the room back; `kept`: all but these bytes. */
  releaseBody(token: string, id: number, kept?: number): Promise<void>;
};

export type BodyRead =
  | { bytes: Uint8Array<ArrayBuffer> }
  | { problem: 'too large' | 'too many values' | 'no room' | 'busy' | 'ended' | 'late' };

/**
 * Reads the body of one request of the run that holds `token`, at most `max` bytes, once the run and the process have room for it, and counts
 * its values: what it gives may be parsed. `done` gives the room back.
 */
export class BodyReader {
  /** The room of the run, */
  private id: number | null = null;
  /** and of the process. */
  private place: number | null = null;
  /** Says that the place is still held, while a provider takes its time. */
  private held: ReturnType<typeof setInterval> | undefined;
  private readonly host: BodyHost;
  private readonly token: string;
  private readonly workspaceId: string;
  private readonly readMs: number;
  private readonly process: ProcessRoom;

  constructor(host: BodyHost, token: string, workspaceId: string, readMs: number = BODY_READ_MS, process: ProcessRoom = processRoom) {
    this.host = host;
    this.token = token;
    this.workspaceId = workspaceId;
    this.readMs = readMs;
    this.process = process;
  }

  /** `kept`: the objects of the body are still used after a wait, so they take room too. Else they are gone before anything else runs. */
  async read(request: Request, max: number, kept = false): Promise<BodyRead> {
    const header = request.headers.get('content-length');
    const length = header !== null && /^\d{1,15}$/.test(header) ? Number(header) : null;
    if (length !== null && length > max) return { problem: 'too large' };
    if (!request.body) return { bytes: new Uint8Array() };
    // A body with no length can be as large as any.
    const room = length ?? max;
    if (room > SMALL_BODY) {
      const problem = await this.hold(room);
      if (problem) return { problem };
    }
    // The objects of a body take up to two bytes for each of its own. Asked at once when the length is known, so that two such requests
    // do not wait for each other's room.
    if (!(await this.takePlace(kept && length !== null ? 3 * room : room))) return { problem: 'busy' };
    const read = await readWithin(request.body, room, this.readMs);
    if ('problem' in read) return read;
    const size = read.bytes.byteLength;
    // One that did not say its length held the most; it keeps what it has.
    if (length === null) this.written(read.bytes.buffer.byteLength);
    if (length === null && this.id !== null) {
      await this.host.releaseBody(this.token, this.id, size);
      if (size <= SMALL_BODY) this.id = null;
    }
    if (!(await this.process.turn(this.workspaceId))) return { problem: 'busy' };
    const values = countValues(read.bytes);
    this.process.spend(this.workspaceId, size, Math.min(values, MAX_BODY_VALUES));
    if (values === Infinity) return { problem: 'too many values' };
    // A small text of many values is large as objects: it takes the place of a large body.
    if (this.id === null && values > SMALL_VALUES) {
      const problem = await this.hold(SMALL_BODY + 1);
      if (problem) return { problem };
    }
    if (kept) {
      const more = await this.process.takeMore(this.place!, values * VALUE_BYTES + (length === null ? 2 * size : 0));
      if (more !== true) return { problem: more === 'never' ? 'too many values' : 'busy' };
    }
    return read;
  }

  /** This many bytes stay until the answer, in the place of the body. */
  written(bytes: number): void {
    if (this.place !== null) this.process.keep(this.place, bytes);
  }

  /** Room for something else that the request brings into memory (a page that it opens), in the place of its body's. `done` gives it back. */
  async room(bytes: number): Promise<'ended' | 'no room' | 'busy' | null> {
    await this.done();
    const problem = await this.hold(bytes);
    if (problem) return problem;
    return (await this.takePlace(bytes)) ? null : 'busy';
  }

  private async takePlace(bytes: number): Promise<boolean> {
    const place = await this.process.take(this.workspaceId, bytes);
    if (place === null) return false;
    this.place = place;
    this.held = setInterval(() => this.process.still(place), HELD_MS);
    return true;
  }

  /** Takes room of the run for this many bytes; the problem when there is none. */
  private async hold(bytes: number): Promise<'ended' | 'no room' | null> {
    const held = await this.host.holdBody(this.token, bytes);
    if (held === null) return 'ended';
    if (held === 'no room') return held;
    this.id = held;
    return null;
  }

  async done(): Promise<void> {
    clearInterval(this.held);
    if (this.place !== null) this.process.give(this.place);
    this.place = null;
    if (this.id === null) return;
    const { id } = this;
    this.id = null;
    await this.host.releaseBody(this.token, id);
  }
}

/** The whole body, when it has at most `max` bytes and comes in time. It is read into one place, never held twice. */
async function readWithin(body: ReadableStream<Uint8Array>, max: number, ms: number): Promise<BodyRead> {
  const reader = body.getReader();
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    void reader.cancel().catch(() => {});
  }, ms);
  const whole = new Uint8Array(max);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (late) return { problem: 'late' };
      if (done) break;
      if (size + value.byteLength > max) {
        void reader.cancel().catch(() => {});
        return { problem: 'too large' };
      }
      whole.set(value, size);
      size += value.byteLength;
    }
  } finally {
    clearTimeout(timer);
  }
  // A copy of its own size when that is much smaller than the place: both together are at most one and a half times the place, for a moment.
  return { bytes: size > max / 2 ? whole.subarray(0, size) : whole.slice(0, size) };
}
