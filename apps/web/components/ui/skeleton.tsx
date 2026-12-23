import { cn } from "@/libs/utils/cn"

function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("animate-pulse rounded-sm bg-neutral-fill", className)}
      {...props}
    />
  )
}

// ── Shared skeleton composables ─────────────────────────────────────
// Reusable building blocks for loading states. Compose these instead of
// writing raw animate-pulse divs in every component.

/** Page header skeleton: title + subtitle + optional action button(s). */
function SkeletonHeader({ action, doubleAction, className }: {
  action?: boolean;
  doubleAction?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-4 md:flex-row md:items-center md:justify-between", className)}>
      <div>
        <div className="h-6 w-32 bg-neutral-fill rounded-sm animate-pulse" />
        <div className="h-4 w-48 bg-neutral-fill rounded-sm animate-pulse mt-1" />
      </div>
      {action && (
        <div className="flex gap-2">
          <div className="h-9 w-32 bg-neutral-fill rounded-md animate-pulse" />
          {doubleAction && <div className="h-9 w-32 bg-neutral-fill rounded-md animate-pulse" />}
        </div>
      )}
    </div>
  );
}

/** Table skeleton: header row + N data rows with variable-width cells. */
function SkeletonTable({ rows = 3, cols = 4, className }: {
  rows?: number;
  cols?: number;
  className?: string;
}) {
  // Vary cell widths to look natural
  const widths = ["w-1/4", "w-1/3", "w-1/5", "w-1/6", "w-1/4", "w-1/5"];
  return (
    <div className={cn("border border-border bg-card overflow-hidden rounded-lg", className)}>
      <div className="h-10 border-b border-border bg-neutral-fill/50" />
      {Array.from({ length: rows }).map((_, i) => (
        // oxlint-disable-next-line react/no-array-index-key -- fixed-length placeholder rows, never reorder
        <div key={i} className="flex items-center gap-4 px-4 py-3 border-b border-border last:border-0 animate-pulse">
          {Array.from({ length: cols }).map((_, j) => (
            // oxlint-disable-next-line react/no-array-index-key -- fixed-length placeholder rows, never reorder
            <div key={j} className={cn("h-4 bg-neutral-fill rounded-sm", widths[j % widths.length])} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Filter bar skeleton: row of pill-shaped placeholders. */
function SkeletonFilterBar({ count = 4, className }: {
  count?: number;
  className?: string;
}) {
  const widths = ["w-20", "w-24", "w-16", "w-28", "w-20"];
  return (
    <div className={cn("flex items-center gap-2 animate-pulse", className)}>
      {Array.from({ length: count }).map((_, i) => (
        // oxlint-disable-next-line react/no-array-index-key -- fixed-length placeholder rows, never reorder
        <div key={i} className={cn("h-8 bg-neutral-fill rounded-sm", widths[i % widths.length])} />
      ))}
    </div>
  );
}

/** Card grid skeleton: responsive grid of card placeholders. */
function SkeletonCardGrid({ count = 6, withImage, className }: {
  count?: number;
  withImage?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4", className)}>
      {Array.from({ length: count }).map((_, i) => (
        // oxlint-disable-next-line react/no-array-index-key -- fixed-length placeholder rows, never reorder
        <div key={i} className="bg-card border border-border rounded-lg overflow-hidden animate-pulse">
          {withImage && <div className="aspect-video bg-neutral-fill" />}
          <div className="p-3 space-y-2">
            <div className="h-4 bg-neutral-fill rounded-sm w-3/4" />
            <div className="h-3 bg-neutral-fill rounded-sm w-1/2" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** List skeleton: repeated rows with icon + text lines + optional actions. */
function SkeletonList({ count = 3, withActions, className }: {
  count?: number;
  withActions?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("space-y-1", className)}>
      {Array.from({ length: count }).map((_, i) => (
        // oxlint-disable-next-line react/no-array-index-key -- fixed-length placeholder rows, never reorder
        <div key={i} className="flex items-center gap-3 px-2 py-2 animate-pulse">
          <div className="w-4 h-4 bg-neutral-fill rounded-full shrink-0" />
          <div className="flex-1 space-y-1.5">
            <div className="h-3 bg-neutral-fill rounded-sm w-3/4" />
            <div className="h-2.5 bg-neutral-fill rounded-sm w-1/3" />
          </div>
          {withActions && (
            <div className="flex gap-1.5">
              <div className="w-7 h-7 bg-neutral-fill rounded-sm" />
              <div className="w-7 h-7 bg-neutral-fill rounded-sm" />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/** Stat row skeleton: label + value pairs with optional progress bar. */
function SkeletonStats({ count = 2, withProgress, className }: {
  count?: number;
  withProgress?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("space-y-3", className)}>
      {Array.from({ length: count }).map((_, i) => (
        // oxlint-disable-next-line react/no-array-index-key -- fixed-length placeholder rows, never reorder
        <div key={i} className="animate-pulse">
          <div className="flex items-center gap-2">
            <div className="h-4 w-4 bg-neutral-fill rounded-sm" />
            <div className="h-3 w-20 bg-neutral-fill rounded-sm" />
            <div className="h-3 w-12 bg-neutral-fill rounded-sm ml-auto" />
          </div>
          {withProgress && <div className="h-1.5 w-full bg-neutral-fill rounded-full mt-2" />}
        </div>
      ))}
    </div>
  );
}

export {
  Skeleton,
  SkeletonHeader,
  SkeletonTable,
  SkeletonFilterBar,
  SkeletonCardGrid,
  SkeletonList,
  SkeletonStats,
}
