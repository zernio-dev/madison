// Today's agent time (`AgentTime`, madison/workspace-chat-rpc.ts) in words. No import: the browser loads this file.

const count = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'}`;

/** `0 minutes`, `1 hour`, `1 hour 25 minutes`: whole minutes, a started one not counted. */
export function timeText(seconds: number): string {
  const minutes = Math.floor(Math.max(0, seconds) / 60);
  const parts = [
    ...(minutes >= 60 ? [count(Math.floor(minutes / 60), 'hour')] : []),
    ...(minutes < 60 || minutes % 60 > 0 ? [count(minutes % 60, 'minute')] : []),
  ];
  return parts.join(' ');
}

/** The chats say it at this much left, or at a quarter of the day's time when that is less. */
export const LOW_SECONDS = 30 * 60;

/** How little is left, when a chat must say it (`aboutText`); null when enough is left. */
export function lowTimeText(leftSeconds: number, totalSeconds: number): string | null {
  if (!(leftSeconds <= Math.min(LOW_SECONDS, totalSeconds / 4))) return null;
  return aboutText(leftSeconds);
}

/** `30 minutes` or `1 minute`: in steps of 5 from 10 up, and never none. */
export function aboutText(seconds: number): string {
  const minutes = Math.max(1, Math.floor(seconds / 60));
  return count(minutes >= 10 ? Math.round(seconds / 300) * 5 : minutes, 'minute');
}
