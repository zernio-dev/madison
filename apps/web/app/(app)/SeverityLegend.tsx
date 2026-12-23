import type { LiveCount } from '@madison/core/madison';
import { severityTiers, type Severity } from './severities';

/**
 * The severities of the ring in one line under it ("2 critical"). Each lists its problems beside the ring, and all of them again when
 * pressed twice: for a finger, a keyboard and a screen reader, which skips the ring.
 */
export function SeverityLegend({
  live,
  picked,
  onActive,
  onSeverity,
}: {
  live: LiveCount[];
  /** The severity whose problems are listed. */
  picked: Severity | null;
  onActive: (severity: Severity | null) => void;
  onSeverity: (severity: Severity) => void;
}) {
  const tiers = severityTiers(live);
  if (tiers.length === 0) return null;
  return (
    <ul aria-label="Open problems by severity" className="flex flex-wrap items-center justify-center gap-x-1 sm:max-xl:justify-start">
      {tiers.map(({ key, label, color, value }) => (
        <li key={key}>
          <button
            type="button"
            onClick={() => onSeverity(key)}
            onMouseEnter={() => onActive(key)}
            onMouseLeave={() => onActive(null)}
            onFocus={() => onActive(key)}
            onBlur={() => onActive(null)}
            aria-pressed={picked === key}
            aria-label={`List the ${label} problems (${value})`}
            className="flex h-7 items-center gap-1.5 px-1.5 text-sm whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-accent aria-pressed:text-foreground"
          >
            <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden />
            <span>
              <span className="font-medium tabular-nums text-foreground">{value}</span> {label}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
