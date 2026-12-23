/** Longer than the server's own limit of a usual request, so the server's own words come first when it gives up. */
export const READ_LIMIT_MS = 90 * 1000;
const WRITE_LIMIT_MS = 120 * 1000;
/** For the requests whose route may work for minutes: an ad change, the brain, the undo of a rule's change. */
export const LONG_LIMIT_MS = 310 * 1000;

/** Madison's server gave no answer: in time, or at all. The message is for the person. */
export class NoAnswerError extends Error {
  constructor(
    message: string,
    /** The time limit passed: the server is there and is slow, so the page does not ask again by itself. */
    readonly late: boolean,
    cause: unknown,
  ) {
    super(message, { cause });
  }
}

const READ_NEXT = 'Try again.';
/** A write with no answer can still be done, so the text never says that it failed. */
const WRITE_NEXT = 'It may still be done: look before you try again.';
/** A status that has no body: `new Response` takes none for it. */
const NO_BODY = new Set([101, 204, 205, 304]);

/** The host cut the route off at its own limit: the work can still be done, as with no answer. */
class CutOff extends Error {}

/** Whether an error has the words of one of Madison's routes (`{ error: "…" }`), and is not the bare page of the host. */
function hasWords(body: ArrayBuffer): boolean {
  try {
    const { error, message } = JSON.parse(new TextDecoder().decode(body)) as { error?: unknown; message?: unknown };
    return typeof error === 'string' || typeof message === 'string';
  } catch {
    return false;
  }
}

export type TimedInit = Omit<RequestInit, 'signal'> & { limitMs?: number; next?: string };

/**
 * `fetch` for a request of the page to Madison, with an end: no answer within `limitMs`, body included, is a NoAnswerError in plain words,
 * and so is a connection that fails. `next` is what the person does then.
 */
export async function timedFetch(url: string, { limitMs, next, ...init }: TimedInit = {}): Promise<Response> {
  const reads = (init.method ?? 'GET') === 'GET';
  const then = next ?? (reads ? READ_NEXT : WRITE_NEXT);
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), limitMs ?? (reads ? READ_LIMIT_MS : WRITE_LIMIT_MS));
  try {
    const response = await fetch(url, { ...init, signal: stop.signal });
    if (NO_BODY.has(response.status)) return response;
    // Read whole here, so that an answer that stops half way ends in time too.
    const body = await response.arrayBuffer();
    if (response.status === 504 && !hasWords(body)) throw new CutOff();
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  } catch (error) {
    const late = stop.signal.aborted || error instanceof CutOff;
    throw new NoAnswerError(`${late ? 'Madison did not answer in time.' : 'The connection to Madison dropped.'} ${then}`, late, error);
  } finally {
    clearTimeout(timer);
  }
}
