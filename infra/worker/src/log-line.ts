import { errorForLog } from '@madison/errors';

/** More than the longest line of `reportError`, which keeps its causes at the end. */
const LINE_CHARS = 5_000;

/**
 * A line of this Worker's log. Many lines carry the message of an error of another service: keys, tokens and emails are masked, and the
 * values of a failed query are left out.
 */
export const logLine = (line: string): void => console.log(errorForLog(line, LINE_CHARS));
export const alertLine = (line: string): void => console.error(errorForLog(line, LINE_CHARS));
