/**
 * The words of another service (Zernio, an ad platform) in Madison's own errors. Zernio writes them for people: they name the field and
 * the limit. But they can also hold what an ad platform or a server wrote. A person reads only a short, plain sentence with nothing
 * private in it; else Madison's own words with an error id, and the log has the rest.
 */
import { leaksIn } from './leak-patterns.ts';
import { redactUrlSecrets } from './redact-url-secrets.ts';
import { errorForLog, reportError } from './report-error.ts';

const MAX_CHARS = 600;
/** Lines, JSON, HTML, an internal id (Mongo, UUID, of a workspace), an IP address, a source file, or the words of a database. */
const NOT_PLAIN =
  /[\r\n{}]|<\/?[a-z!][^>]*>|\b[0-9a-f]{24,}\b|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\bws_\w|\b\d{1,3}(?:\.\d{1,3}){3}\b|\/[\w.-]+\.(?:[cm]?[jt]s|py|go|rb|java)\b|authentication failed for user|\brelation "|violates \w+(?:-\w+)? constraint|syntax error at|\b(?:column|database|table|role) "[^"]*" does not exist|cannot read propert|is not a function\b|\(node:/i;
/** A program's error (`TypeError:`, `Error: 502`, and not "Google Ads API Error: The bid is too low."), or a code of the system (`ECONNRESET`). */
const PROGRAM_ERROR =
  /\b\w+(?:Error|Exception):|(?:^|: )(?:Error|Exception):|\bError: \d{3}\b|\bUND_ERR_|\bE(?:HOST|NET|CONN|ADDR|PIPE|NOENT|ACCES|PERM|TIMEDOUT|AI_)\w*/;

/** The sentence as a person may read it, or null. A text that the log would mask is not for a person either. */
export function relayedWords(said: unknown): string | null {
  if (typeof said !== 'string') return null;
  const text = said.trim();
  if (!text || text.length > MAX_CHARS || NOT_PLAIN.test(text) || PROGRAM_ERROR.test(text)) return null;
  return leaksIn(text).length === 0 && redactUrlSecrets(text) === text ? text : null;
}

/** The sentence of the other service, or `text` with an error id, whose log line has what the service said. */
export const relayedText = ({ said, ...report }: { where: string; said: unknown; text: string; log?: (line: string) => void }): string =>
  relayedWords(said) ?? reportError({ ...report, error: said ?? 'no reason given' }).text;

/** A reason inside a longer text: the sentence of the other service, or null and a line in the log with what it said. */
export function relayedReason({
  where,
  said,
  log = (line) => console.error(line),
}: {
  where: string;
  said: unknown;
  log?: (line: string) => void;
}): string | null {
  const words = relayedWords(said);
  if (words === null && said) log(`${where}, a reason that is not shown: ${errorForLog(said)}`);
  return words;
}
