// The hook writes a line for each request that it refuses or that fails, and a loop in a sandbox can send many. So each workspace has a
// share of lines in a Worker process; what is over it is counted, and one line says how many were left out.

/** A workspace may write this many lines in a minute. */
export const LINES_PER_MINUTE = 60;
const MINUTE = 60_000;
/** The most workspaces that are known at the same time: over it all start again. */
const MAX_KNOWN = 5_000;

/** By the log that the lines go to (the Worker has one), then by workspace. */
const logs = new WeakMap<object, Map<string, { since: number; lines: number }>>();

/** `log` with the share of this workspace. */
export function shareOfLog(workspaceId: string, log: (line: string) => void, now: () => number = Date.now): (line: string) => void {
  const shares = logs.get(log) ?? new Map<string, { since: number; lines: number }>();
  logs.set(log, shares);
  return (line) => {
    const at = now();
    let share = shares.get(workspaceId);
    if (!share || at - share.since >= MINUTE) {
      if (share && share.lines > LINES_PER_MINUTE)
        log(`outbound ${workspaceId}: ${share.lines - LINES_PER_MINUTE} more lines were left out in a minute`);
      if (shares.size >= MAX_KNOWN) shares.clear();
      share = { since: at, lines: 0 };
      shares.set(workspaceId, share);
    }
    share.lines += 1;
    if (share.lines <= LINES_PER_MINUTE) log(line);
    else if (share.lines === LINES_PER_MINUTE + 1) log(`outbound ${workspaceId}: too many lines; the rest of this minute is left out`);
  };
}
