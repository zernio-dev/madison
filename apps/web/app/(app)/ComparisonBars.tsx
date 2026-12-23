import { CHART_COLORS, SEVERITY_COLORS } from '@/components/admin-ui/chart-style';
import type { Comparison } from './comparison';
import type { Tone } from './tone';

/** The bars take the colours of the ring at the top of the page, not the darker ones of text. */
const FILL: Record<Tone, string> = {
  danger: SEVERITY_COLORS.critical,
  warning: SEVERITY_COLORS.warn,
  info: SEVERITY_COLORS.info,
  success: CHART_COLORS.neutral,
  neutral: CHART_COLORS.neutral,
};
const TEXT: Record<Tone, string> = {
  danger: 'text-danger',
  warning: 'text-warning',
  info: 'text-info',
  success: 'text-success',
  neutral: 'text-foreground',
};

/** How far a number is from its usual: the times it is, large, over one bar for each. */
export function ComparisonBars({ comparison, tone }: { comparison: Comparison; tone: Tone }) {
  const { title, ratio, now, reference } = comparison;
  const biggest = Math.max(now.value, reference.value);
  return (
    <figure
      className="space-y-3 border border-border px-4 py-3"
      aria-label={`${title}: ${now.text}, ${reference.label.toLowerCase()} ${reference.text}`}
    >
      <figcaption className="flex items-baseline justify-between gap-3">
        <span className="text-sm text-muted-foreground">{title}</span>
        <span className={`text-2xl font-medium leading-none tabular-nums tracking-tight ${TEXT[tone]}`}>{ratio}</span>
      </figcaption>
      <div className="space-y-2.5">
        {[
          { ...now, color: FILL[tone] },
          { ...reference, color: 'color-mix(in srgb, currentColor 30%, transparent)' },
        ].map((bar) => (
          <div key={bar.label} className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="text-muted-foreground">{bar.label}</span>
              <span className="font-medium tabular-nums text-foreground">{bar.text}</span>
            </div>
            <div className="h-2 bg-muted">
              <div
                className="h-full text-muted-foreground"
                style={{ width: `${(bar.value / biggest) * 100}%`, backgroundColor: bar.color }}
              />
            </div>
          </div>
        ))}
      </div>
    </figure>
  );
}
