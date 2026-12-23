import { OUT_OF_TIME, type TOO_MANY_CAMPAIGNS } from '@madison/core/madison/stored-errors';
import type { ZernioApi } from '@madison/core/zernio-api/client';
import type { ZernioClient } from './zernio-client';

/** Thrown by a source that has no time left: what it read so far is not whole, so the sweep counts it as not read. Its text is stored. */
export class OutOfTimeError extends Error {
  constructor(message: typeof OUT_OF_TIME | typeof TOO_MANY_CAMPAIGNS = OUT_OF_TIME) {
    super(message);
  }
}

/** The client with the end of the sweep's time: a call that waits for an answer then ends too. */
export const clientUntil = (client: Pick<ZernioApi, 'request'>, stop: AbortSignal): ZernioClient => ({
  get: (path, query, schema) => client.request({ method: 'GET', path, query, schema, stop }),
});

/** A wait that ends early when the sweep has no time left. */
export const sleepUntil =
  (stop: AbortSignal) =>
  (ms: number): Promise<void> =>
    new Promise((resolve) => {
      if (stop.aborted) return resolve();
      const done = () => {
        clearTimeout(timer);
        stop.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      stop.addEventListener('abort', done);
    });
