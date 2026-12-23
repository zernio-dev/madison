'use client';

import { useCallback, useState } from 'react';

/**
 * One thing that a person started and waits for: `waiting` while it runs, then done or a `problem` in words. `WaitStatus` and
 * `WaitProblem` show the two. The requests that it waits for have their own time limit (libs/timed-fetch.ts), so a wait always ends.
 */
export function useWait() {
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  /** Runs `work`; true when it is done. `otherwise` is the problem for a failure that has no words of its own. */
  const run = useCallback(async (work: () => Promise<unknown>, otherwise: string): Promise<boolean> => {
    setProblem(null);
    setWaiting(true);
    try {
      await work();
      return true;
    } catch (error) {
      setProblem((error instanceof Error && error.message) || otherwise);
      return false;
    } finally {
      setWaiting(false);
    }
  }, []);
  return { waiting, problem, setProblem, run };
}
