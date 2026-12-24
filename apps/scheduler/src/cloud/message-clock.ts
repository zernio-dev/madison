import { AsyncLocalStorage } from 'node:async_hooks';

/** The parts of one message's work that its line in the log names. They can run at the same time, so they do not add up to the whole. */
export type Part = 'login' | 'settings' | 'start' | 'zernio' | 'database' | 'rules';

/** Per message: how long at least one work of each part ran, in ms, also work that still goes on at the end. It holds numbers only. */
class MessageClock {
  private readonly parts = new Map<Part, { open: number; since: number; total: number }>();

  begin(part: Part): () => void {
    const entry = this.parts.get(part) ?? { open: 0, since: 0, total: 0 };
    this.parts.set(part, entry);
    if (entry.open++ === 0) entry.since = Date.now();
    return () => {
      if (--entry.open === 0) entry.total += Date.now() - entry.since;
    };
  }

  read(): Partial<Record<Part, number>> {
    return Object.fromEntries([...this.parts].map(([part, { open, since, total }]) => [part, total + (open > 0 ? Date.now() - since : 0)]));
  }
}

const clocks = new AsyncLocalStorage<MessageClock>();

/** Runs one message's work with a clock of its own, and tells `said` the times at the end. */
export async function withMessageClock<T>(
  run: () => Promise<T>,
  said: (times: Partial<Record<Part, number>> & { all: number }) => void,
): Promise<T> {
  const clock = new MessageClock();
  const started = Date.now();
  try {
    return await clocks.run(clock, run);
  } finally {
    said({ ...clock.read(), all: Date.now() - started });
  }
}

/** Counts the time of `work` for the message that it runs in. Outside a message it only runs it. */
export async function timed<T>(part: Part, work: () => Promise<T>): Promise<T> {
  const end = clocks.getStore()?.begin(part);
  try {
    return await work();
  } finally {
    end?.();
  }
}
