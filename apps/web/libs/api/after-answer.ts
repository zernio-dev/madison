import { after } from 'next/server';

/** Runs `task` after the route's answer is sent; Next's `after` throws outside a request scope (tests), and there it runs now. */
export const afterAnswer = (task: () => Promise<void>): void => {
  try {
    after(task);
  } catch {
    void task();
  }
};

/** Lets `work` come to its end also when the person closes the page before the answer: a Worker stops the request then. */
export const evenWhenLeft = <T>(work: Promise<T>): Promise<T> => {
  try {
    after(work.catch(() => undefined));
  } catch {
    // Outside a request scope (tests) nothing stops it.
  }
  return work;
};
