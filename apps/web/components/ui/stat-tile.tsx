import Link from "next/link";
import type { ReactNode } from "react";
import type { LucideIcon } from "@/components/ui/icons";
import { Badge } from "@/components/ui/badge";
import { StatusPill, type PillVariant } from "@/components/ui/status-pill";
import { cn } from "@/libs/design-system";

type Trend = "up" | "down" | "flat";

const TREND_COLOR: Record<Trend, string> = {
  up: "text-success",
  down: "text-danger",
  flat: "text-muted-foreground",
};

const TREND_PILL: Record<Trend, PillVariant> = {
  up: "success",
  down: "danger",
  flat: "neutral",
};

// Both sizes share one anatomy (pixel label, number, change, hint) and differ only in scale: a large number carries its
// change in a state pill, a small one as plain coloured text.
const TILE_SIZES = {
  sm: { tile: "p-2", value: "tabular-nums text-foreground type-heading-16", label: "type-data-label", pillDelta: false },
  lg: { tile: "p-3", value: "type-metric", label: "type-data-label", pillDelta: true },
} as const;

interface StatTileProps {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  action?: ReactNode;
  delta?: { value: string; trend: Trend };
  /** Give every tile of a grid an icon, or none of them. */
  icon?: LucideIcon;
  /** `sm` (default) fits five or six tiles across a drawer; `lg` is the page-level KPI on the type-metric role. */
  size?: keyof typeof TILE_SIZES;
  /** The whole tile links here (the page behind the number). Leave `action` unset on a linked or clickable tile. */
  href?: string;
  /** The whole tile is a button, e.g. a filter; `pressed` marks the active one. */
  onClick?: () => void;
  pressed?: boolean;
}

function Delta({ delta, pill }: { delta: NonNullable<StatTileProps["delta"]>; pill: boolean }) {
  if (pill) return <StatusPill label={delta.value} variant={TREND_PILL[delta.trend]} className="look-v2:inline-flex tabular-nums" />;
  return <span className={cn("text-sm tabular-nums", TREND_COLOR[delta.trend])}>{delta.value}</span>;
}

const INTERACTIVE_TILE = "transition-colors hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

/**
 * One number with its label: the pixel label on top, then the number with its change on the same line, and the hint (the
 * period, a unit) closes the tile as an outline chip, so the labels and numbers of tiles with and without one stay aligned.
 */
export function StatTile({ label, value, hint, action, delta, icon: Icon, size = "sm", href, onClick, pressed }: StatTileProps) {
  const styles = TILE_SIZES[size];
  const tileClass = cn("flex min-w-0 flex-col gap-1 bg-card text-left", styles.tile, (href || onClick) && INTERACTIVE_TILE, pressed && "bg-accent");
  const body = (
    <>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={styles.value}>{value}</span>
        {delta && <Delta delta={delta} pill={styles.pillDelta} />}
      </div>
      <div className={cn("order-first flex items-center gap-1", styles.label)}>
        {Icon && <Icon className="size-3 shrink-0" aria-hidden />}
        <span className="min-w-0 break-words">{label}</span>
      </div>
      {/* The hint wraps on a narrow tile rather than cutting off: it often carries the one fact the number needs (a due date, a top-up rule). */}
      {hint && <Badge variant="outline" className="h-auto max-w-full self-start whitespace-normal look-v2:h-auto look-v2:min-h-5"><span className="min-w-0 break-words">{hint}</span></Badge>}
      {action && <div className="self-start">{action}</div>}
    </>
  );
  if (href) return <Link href={href} data-slot="stat-tile" className={tileClass}>{body}</Link>;
  if (onClick) return <button type="button" data-slot="stat-tile" aria-pressed={pressed} onClick={onClick} className={tileClass}>{body}</button>;
  return <div data-slot="stat-tile" className={tileClass}>{body}</div>;
}

// `columns` is the most a row holds: a tile never gets narrower than 8rem, so a phone or a drawer wraps the row instead of
// cutting labels and numbers.
const GRID_COLUMNS = {
  2: "grid-cols-[repeat(auto-fit,minmax(max(8rem,calc((100%_-_1px)/2)),1fr))]",
  3: "grid-cols-[repeat(auto-fit,minmax(max(8rem,calc((100%_-_2px)/3)),1fr))]",
  4: "grid-cols-[repeat(auto-fit,minmax(max(8rem,calc((100%_-_3px)/4)),1fr))]",
  5: "grid-cols-[repeat(auto-fit,minmax(max(8rem,calc((100%_-_4px)/5)),1fr))]",
  6: "grid-cols-[repeat(auto-fit,minmax(max(8rem,calc((100%_-_5px)/6)),1fr))]",
} as const;

interface StatGridProps {
  columns?: keyof typeof GRID_COLUMNS;
  children: ReactNode;
  className?: string;
}

export function StatGrid({ columns = 4, children, className }: StatGridProps) {
  // The grid is one bordered panel and each tile draws its own outline over the 1px gaps, so the empty slots of a short
  // last row stay white instead of showing the divider colour.
  return (
    <div className={cn("grid gap-px border border-border bg-card [&>*]:outline [&>*]:outline-1 [&>*]:outline-border", GRID_COLUMNS[columns], className)}>
      {children}
    </div>
  );
}
