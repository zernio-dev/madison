"use client";

import { ChevronLeft, ChevronRight, MoreHorizontal } from "@/components/ui/icons";
import { cn } from "@/libs/utils/cn";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** Pagination as a table's footer: a rule above and the table's own side padding. */
export const PAGINATION_FOOTER_CLASS = "border-t border-border px-4 py-3 look-v2:px-2 look-v2:py-1";

interface PaginationProps {
  page: number;
  pages: number;
  total: number;
  limit: number;
  loading?: boolean;
  onPageChange: (page: number) => void;
  /** Rows-per-page choices. With `onLimitChange`, a selector shows next to the summary. */
  pageSizes?: readonly number[];
  onLimitChange?: (limit: number) => void;
  /** What is counted, after the total ("1–20 of 500 campaigns"), for a list whose rows are not what the pages count. */
  noun?: string;
  /** Appended to the summary after a dot, e.g. the rows the page shows ("2,448 ads"). */
  note?: string | null;
  /** Prev and next only, for a list read by cursor that cannot jump to a page. */
  sequential?: boolean;
  className?: string;
}

/**
 * Reusable pagination component with page numbers, prev/next buttons, and summary text.
 * Follows shadcn/ui styling conventions. Shows up to 5 page buttons with ellipsis for gaps.
 * Given `pageSizes` and `onLimitChange` it also offers a rows-per-page selector.
 */
export function Pagination({ page, pages, total, limit, loading, onPageChange, pageSizes, onLimitChange, noun, note, sequential = false, className }: PaginationProps) {
  // A single page keeps the selector while a smaller size would split it, so a large size can be undone.
  const sizes = pageSizes && onLimitChange && total > Math.min(...pageSizes)
    ? [...new Set([...pageSizes, limit])].sort((a, b) => a - b)
    : null;
  if (pages <= 1 && !sizes) return null;

  // Build visible page numbers: always show first, last, current, and neighbors
  const getPageNumbers = (): (number | 'ellipsis')[] => {
    const items: (number | 'ellipsis')[] = [];
    if (pages <= 7) {
      for (let i = 1; i <= pages; i++) items.push(i);
      return items;
    }
    items.push(1);
    if (page > 3) items.push('ellipsis');
    for (let i = Math.max(2, page - 1); i <= Math.min(pages - 1, page + 1); i++) {
      items.push(i);
    }
    if (page < pages - 2) items.push('ellipsis');
    items.push(pages);
    return items;
  };

  const from = ((page - 1) * limit) + 1;
  const to = Math.min(page * limit, total);

  return (
    <div className={cn("flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between", className)}>
      <div className="flex items-center justify-center gap-3 sm:justify-start">
        {/* A note may wrap under the range on a phone, never inside either part. */}
        <p className="text-sm text-muted-foreground look-v2:text-sm tabular-nums">
          <span className="whitespace-nowrap">{from.toLocaleString("en-US")}&ndash;{to.toLocaleString("en-US")} of {total.toLocaleString("en-US")}{noun && ` ${noun}`}</span>
          {note && <span className="whitespace-nowrap"> · {note}</span>}
        </p>
        {sizes && onLimitChange && (
          <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
            {/* Under xl the number alone does: the label would squeeze a pager that shares its row with tabs. */}
            <span className="hidden whitespace-nowrap xl:inline">Rows per page</span>
            <Select value={String(limit)} onValueChange={(value) => onLimitChange(Number(value))} disabled={loading}>
              <SelectTrigger aria-label="Rows per page" className="h-8 w-auto gap-1 px-2 text-xs tabular-nums">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {sizes.map((size) => (
                  <SelectItem key={size} value={String(size)}>{size}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>

      {pages > 1 && (
        <div className="flex items-center justify-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Previous page"
            onClick={() => onPageChange(page - 1)}
            disabled={page === 1 || loading}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>

          {!sequential && getPageNumbers().map((item, i) =>
            item === 'ellipsis' ? (
              // oxlint-disable-next-line react/no-array-index-key -- items have no stable id to key on
              <span key={`e${i}`} className="flex h-8 w-8 items-center justify-center text-muted-foreground">
                <MoreHorizontal className="h-4 w-4" />
              </span>
            ) : (
              <Button
                key={item}
                variant={item === page ? "outline" : "ghost"}
                size="icon-sm"
                className={cn("text-xs", item === page && "pointer-events-none")}
                aria-current={item === page ? "page" : undefined}
                aria-label={`Page ${item}`}
                onClick={() => { if (item !== page) onPageChange(item); }}
                disabled={loading}
              >
                {item}
              </Button>
            )
          )}

          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Next page"
            onClick={() => onPageChange(page + 1)}
            disabled={page === pages || loading}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      )}
    </div>
  );
}
