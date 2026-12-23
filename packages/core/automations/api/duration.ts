import { z } from 'zod';

const UNIT_SECONDS = { d: 86_400, h: 3_600, m: 60, s: 1 } as const;
type DurationUnit = keyof typeof UNIT_SECONDS;
const DURATION = /^(\d{1,5})(s|m|h|d)$/;

export const durationSchema = z.string().regex(DURATION, { error: 'A duration is a whole number and a unit: "30s", "15m", "6h" or "3d"' });

export function durationSeconds(duration: string): number | null {
  const match = DURATION.exec(duration);
  return match ? Number(match[1]) * UNIT_SECONDS[match[2] as DurationUnit] : null;
}

/** The largest unit that divides the duration exactly, so 1440 minutes reads "1d" and 90 minutes "90m". */
export function formatDuration(seconds: number): string {
  if (seconds === 0) return '0m';
  const unit = (Object.keys(UNIT_SECONDS) as DurationUnit[]).find((candidate) => seconds % UNIT_SECONDS[candidate] === 0) ?? 's';
  return `${seconds / UNIT_SECONDS[unit]}${unit}`;
}
