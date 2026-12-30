/** Sends lines to the log destination: a POST of a JSON list with a token. Nothing waits for it, and it never throws. */
import type { SentLine } from './lines.ts';

export interface Destination {
  /** The full address, https only. */
  LOG_DESTINATION_URL?: string;
  LOG_DESTINATION_TOKEN?: string;
}

const TRY_MS = 5_000;
const AGAIN_MS = 1_000;
const LINES_AT_ONCE = 500;

function addressOf(url: string | undefined): string | null {
  if (!url || !URL.canParse(url)) return null;
  const { protocol, username, password } = new URL(url);
  return protocol === 'https:' && !username && !password ? url : null;
}

/** `log` gets one line when lines are lost: never the address, the token or what was sent. */
export async function sendLines(
  lines: readonly SentLine[],
  destination: Destination,
  {
    fetchImpl = fetch,
    log = (line: string) => console.error(line),
    wait = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms)),
  } = {},
): Promise<void> {
  if (lines.length === 0) return;
  const url = addressOf(destination.LOG_DESTINATION_URL);
  const token = destination.LOG_DESTINATION_TOKEN;
  if (!url || !token) return log('The log destination is not set: nothing is sent');

  const once = async (body: string): Promise<{ done: boolean; again: boolean; why: string }> => {
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body,
        // The token goes to this address only.
        redirect: 'manual',
        signal: AbortSignal.timeout(TRY_MS),
      });
      await response.body?.cancel();
      const { ok, status } = response;
      return { done: ok, again: status === 429 || status >= 500, why: `answer ${status}` };
    } catch (error) {
      return {
        done: false,
        again: true,
        why: error instanceof Error && error.name === 'TimeoutError' ? 'no answer in time' : 'no connection',
      };
    }
  };

  for (let from = 0; from < lines.length; from += LINES_AT_ONCE) {
    const part = lines.slice(from, from + LINES_AT_ONCE);
    const body = JSON.stringify(part);
    let sent = await once(body);
    if (!sent.done && sent.again) {
      await wait(AGAIN_MS);
      sent = await once(body);
    }
    if (!sent.done) return log(`The log destination did not take ${lines.length - from} lines: ${sent.why}`);
  }
}
