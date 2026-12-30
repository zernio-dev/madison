/**
 * What a key may ask for, and how often a wrong one may be tried. In the memory of this process: a self-hosted Madison has one web app, and a
 * restart that forgets them opens nothing.
 */
export const LIMITS = {
  wrongKeysPerMinute: 20,
  callsPerMinute: 120,
  /** Each question is work of the model, which costs money. */
  questionsPerHour: 30,
  atTheSameTime: 4,
} as const;

const MINUTE = 60_000;

function counter(most: number, windowMs: number, now: () => number) {
  const times = new Map<string, number[]>();
  const recent = (key: string) => (times.get(key) ?? []).filter((at) => now() - at < windowMs);
  return {
    isFull: (key: string) => recent(key).length >= most,
    add: (key: string) => {
      const kept = [...recent(key), now()];
      times.set(key, kept);
      // The keys that somebody removed stay no longer than their window.
      if (times.size > 100) for (const known of times.keys()) if (recent(known).length === 0) times.delete(known);
    },
  };
}

export function mcpLimits(now: () => number = Date.now) {
  const wrong = counter(LIMITS.wrongKeysPerMinute, MINUTE, now);
  const calls = counter(LIMITS.callsPerMinute, MINUTE, now);
  const questions = counter(LIMITS.questionsPerHour, 60 * MINUTE, now);
  /** The hashes of the keys that worked since the start: many wrong tries do not lock them out. */
  const worked = new Set<string>();
  const running = new Map<string, number>();
  return {
    mayLookUp: (hash: string | null) => !wrong.isFull('') || (hash !== null && worked.has(hash)),
    wrongKey: (hash: string | null) => {
      if (hash !== null) worked.delete(hash);
      wrong.add('');
    },
    rightKey: (hash: string) => void worked.add(hash),
    /** Counts one request of this key; false when it has had its share. */
    takeCall: (keyId: string): boolean => {
      if (calls.isFull(keyId)) return false;
      calls.add(keyId);
      return true;
    },
    takeQuestion: (keyId: string): boolean => {
      if (questions.isFull(keyId)) return false;
      questions.add(keyId);
      return true;
    },
    /** Runs `work` as one of the calls of this key that run now; null when too many do. */
    alongside: async <T>(keyId: string, work: () => Promise<T>): Promise<T | null> => {
      const others = running.get(keyId) ?? 0;
      if (others >= LIMITS.atTheSameTime) return null;
      running.set(keyId, others + 1);
      try {
        return await work();
      } finally {
        const left = (running.get(keyId) ?? 1) - 1;
        if (left > 0) running.set(keyId, left);
        else running.delete(keyId);
      }
    },
  };
}
export type McpLimits = ReturnType<typeof mcpLimits>;
