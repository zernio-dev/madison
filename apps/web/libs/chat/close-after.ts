import { rotateSse } from '@madison/core/madison/chat/rotate';

const ROTATE = new TextEncoder().encode(rotateSse());

/** How often `stays` is asked. */
const LOOK_MS = 30_000;

/**
 * Relays `body` until it ends, `ms` pass, or `stays` says that this person may not read it any more; a look that fails changes nothing.
 * Then it sends `ROTATE_EVENT`, closes cleanly and cancels the upstream
 * read. The event starts with a blank line, so a message cut in the middle is ended first; the browser drops it and
 * gets it again from the last seq it saw.
 */
export function closeAfter(body: ReadableStream<Uint8Array>, ms: number, stays?: () => Promise<boolean>): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let look: ReturnType<typeof setInterval> | undefined;
  let open = true;
  const stopTimers = () => {
    clearTimeout(timer);
    clearInterval(look);
  };
  const finish = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    stopTimers();
    if (open) controller.close();
    open = false;
  };
  const rotate = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (open) controller.enqueue(ROTATE);
    finish(controller);
    reader.cancel().catch(() => {});
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      timer = setTimeout(() => rotate(controller), Math.max(0, ms));
      if (stays)
        look = setInterval(() => {
          void stays()
            .catch(() => true)
            .then((may) => {
              if (!may) rotate(controller);
            });
        }, LOOK_MS);
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) finish(controller);
        else if (open) controller.enqueue(value);
      } catch (error) {
        stopTimers();
        if (open) controller.error(error);
        open = false;
      }
    },
    cancel(reason) {
      stopTimers();
      open = false;
      return reader.cancel(reason);
    },
  });
}
