"use client";

import { Fragment, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref, type RefObject } from "react";
import { useComposedRefs } from "radix-ui/internal";
import { useIsNewLook } from "@/components/dashboard/use-is-new-look";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight, X } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState, ErrorState, type ListEmptyState } from "@/components/ui/empty-state";
import { PAGINATION_FOOTER_CLASS, Pagination } from "@/components/ui/pagination";
import { dataTableOverrideClass, useRecipeOverrides } from "@/components/ui/recipe-overrides";
import { useWindowedRows } from "@/components/ui/use-windowed-rows";
import { cn } from "@/libs/design-system";
import { usePagedRows } from "@/libs/hooks/usePagedRows";

/** Below this breakpoint the column is dropped; put what still matters in the first column's `mobileDetail`. */
type HideBelow = "sm" | "md" | "lg" | "xl";

// Literal class strings so Tailwind generates them.
const HIDE_BELOW: Record<HideBelow, string> = {
  sm: "hidden sm:table-cell",
  md: "hidden md:table-cell",
  lg: "hidden lg:table-cell",
  xl: "hidden xl:table-cell",
};

// Two looks: under the new look a phone shows every column and the table scrolls sideways, instead of
// hiding columns behind a detail line under the name.
const PHONE_SCROLLS = "look-v2:max-md:table-cell";

/** An icon, a row button or the row menu: it keeps the width its cells declare instead of an even share. */
function isUntitled<Row>(column: DataTableColumn<Row>): boolean {
  return column.header === "" || column.id === "row-actions";
}

// Under the new look a titled column never shrinks below this, nor below the width it declares: past it the table
// scrolls sideways instead of cutting its cells. Summed per breakpoint from `md`, where the fixed layout starts, since
// an `lg` or `xl` column only takes its share once it shows.
const MIN_COLUMN_REM = 8;
const UNTITLED_COLUMN_REM = 6;
const FIXED_LAYOUT_BREAKPOINTS = ["md", "lg", "xl"] as const;
const SHOWN_FROM_BREAKPOINT: Record<HideBelow, number> = { sm: 0, md: 0, lg: 1, xl: 2 };
const DECLARED_WIDTH = /(?:^|\s)(?:[\w-]+:)*w-(\d+(?:\.\d+)?)(?=\s|$)/;

function columnMinRem<Row>(column: DataTableColumn<Row>): number {
  const declared = DECLARED_WIDTH.exec(`${column.headerClassName ?? ""} ${isUntitled(column) ? column.className ?? "" : ""}`);
  if (declared) return Number(declared[1]) / 4;
  return isUntitled(column) ? UNTITLED_COLUMN_REM : MIN_COLUMN_REM;
}

const CHEVRON_COLUMN_REM = 2;
// The checkbox column's width, wider on a touch screen so a tap on the first column's photo is not snapped to the checkbox.
// One variable sets both the column and the table's minimum width, so the two never disagree.
const SELECTION_COLUMN_WIDTH = "[--selection-col:2.5rem] pointer-coarse:[--selection-col:3rem]";

function minTableWidths<Row>({ columns, chevron, selection }: { columns: DataTableColumn<Row>[]; chevron: boolean; selection: boolean }): CSSProperties {
  const shown = columns.filter((column) => !column.className?.includes("look-v2:hidden"));
  const fixedRem = chevron ? CHEVRON_COLUMN_REM : 0;
  return Object.fromEntries(FIXED_LAYOUT_BREAKPOINTS.map((breakpoint, index) => {
    const rem = shown.filter((column) => SHOWN_FROM_BREAKPOINT[column.hideBelow ?? "sm"] <= index).reduce((sum, column) => sum + columnMinRem(column), fixedRem);
    return [`--table-min-${breakpoint}`, selection ? `calc(${rem}rem + var(--selection-col))` : `${rem}rem`];
  }));
}

const CONTROL = "button, a, input, select, textarea, label, [role=button], [role=checkbox], [role=switch], [role=menuitem], [role=combobox]";

/**
 * An interactive cell keeps the clicks of its own controls, and of what they open in a portal, from opening the row;
 * a click on the rest of the cell still opens it.
 */
function keepControlClick(event: MouseEvent<HTMLTableCellElement>) {
  const cell = event.currentTarget;
  const target = event.target as HTMLElement;
  const control = target.closest(CONTROL);
  if (!cell.contains(target) || (control && cell.contains(control))) event.stopPropagation();
}

/** A row spanning a table wider than its frame (a phone scrolls every column) keeps its content in the visible part. */
function InView({ children }: { children: ReactNode }) {
  return <div className="sticky left-4 w-[calc(var(--table-view-width,100%)-2rem)]">{children}</div>;
}

/** The frame's visible width as `--table-view-width`, for the rows `InView` pins inside it. */
function useViewWidthVar(scroller: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(() => element.style.setProperty("--table-view-width", `${element.clientWidth}px`));
    observer.observe(element);
    return () => observer.disconnect();
  }, [scroller]);
}

// Every header style sits on the cells, not on <thead>: Safari ignores the position, z-index and background of a row
// group, so a sticky or moved <thead> let the rows paint over it.
const STICKS_IN_FRAME = "[&_th]:sticky [&_th]:top-0 [&_th]:z-10 [&_th]:shadow-[0_1px_0_0_hsl(var(--border))]";
// The rule above is a pseudo-element, since Chrome does not paint a cell's outward shadow above it. It is 2px so it
// still covers the row under it when the scroll-driven header lands on a fractional offset; the extra pixel falls
// outside the scroll area.
const HEADER_RULES = "[&_th]:z-10 [&_th]:shadow-[0_1px_0_0_hsl(var(--border))] [&_th]:before:absolute [&_th]:before:inset-x-0 [&_th]:before:-top-0.5 [&_th]:before:h-0.5 [&_th]:before:bg-border";
// Stuck to the page, the header has left the panel's top border behind, so it draws its own rule above. It sticks 1px
// down so that rule shows; at rest the panel's frame clips it, and the panel's border is the only line.
// A sticky offset counts from inside the page's top padding, so `--data-table-stick-top` takes that padding back out.
const STICKS_TO_PAGE = `[&_th]:sticky [&_th]:[top:var(--data-table-stick-top,1px)] ${HEADER_RULES}`;
// A frame that scrolls sideways traps a sticky header, so the header follows the page with a scroll-driven animation
// instead, run by the compositor; it starts 1px early and stops at the last row, like `STICKS_TO_PAGE`.
const FOLLOWS_PAGE = `[&_th]:relative ${HEADER_RULES} [&_th]:[animation:data-table-head-follow_linear_both] [&_th]:[animation-timeline:--data-table-frame] [&_th]:[animation-range:exit-crossing_-1px_exit-crossing_calc(var(--data-table-head-travel)-1px)]`;
const FOLLOWED_FRAME = "[view-timeline:--data-table-frame_block]";

function scrollingAncestor(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}

/**
 * How the frame scrolls. `page`: a table among other panels leaves the scrolling to the page, so its header sticks to
 * the page. `frame`: the page caps the table's height and the frame scrolls its rows. `follow`: the table is wider than
 * its frame and scrolls sideways inside it, so its header follows the page.
 */
type FrameScroll = "page" | "frame" | "follow";

const HEADER_STYLE: Record<FrameScroll, string> = { page: STICKS_TO_PAGE, frame: STICKS_IN_FRAME, follow: FOLLOWS_PAGE };

function useFrameScroll(frame: RefObject<HTMLDivElement | null>, always: boolean): FrameScroll {
  const [scroll, setScroll] = useState<FrameScroll>("frame");
  useLayoutEffect(() => {
    const element = frame.current;
    const table = element?.firstElementChild;
    if (always || !element || !(table instanceof HTMLElement)) return;
    const page = scrollingAncestor(element);
    const measure = () => {
      const head = table.querySelector("thead");
      element.style.setProperty("--data-table-head-travel", `${table.offsetHeight - (head?.offsetHeight ?? 0)}px`);
      if (page) element.style.setProperty("--data-table-stick-top", `${1 - parseFloat(getComputedStyle(page).paddingTop)}px`);
      if (element.scrollHeight > element.clientHeight + 1) setScroll("frame");
      else setScroll(element.scrollWidth > element.clientWidth + 1 ? "follow" : "page");
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(table);
    return () => observer.disconnect();
  }, [frame, always]);
  return always ? "frame" : scroll;
}

/** The UI Lab's "Many rows" knob repeats a story's rows, so a short fixture still shows how a long table scrolls. */
function repeatForLab<Row>(rows: Row[], times: number | undefined): Row[] {
  return times && times > 1 ? Array.from({ length: times }, () => rows).flat() : rows;
}

/** A column the new look drops (`look-v2:hidden`) stays dropped on phones too, as does every `hideBelow` one of a table that fits the phone. */
function phoneScrolls<Row>(column: DataTableColumn<Row>, fitsPhone: boolean): string | false {
  return !fitsPhone && !!column.hideBelow && !column.className?.includes("look-v2:hidden") && PHONE_SCROLLS;
}

const TABLE_LAYOUT = {
  scrolls: "look-v2:max-md:w-max look-v2:max-md:min-w-full look-v2:md:table-fixed",
  fits: "look-v2:table-fixed",
};

export interface DataTableSort<Key extends string = string> {
  key: Key;
  dir: "asc" | "desc";
}

type Density = "default" | "compact";

// Under the new look the row height is the floor and the padding only shows when a cell holds a second line, so that
// line never touches the row's rules.
const CELL_PADDING: Record<Density, string> = {
  default: "look-v2:h-(--size-row) look-v2:py-1.5 look-v2:md:py-1.5 py-3 md:py-2.5",
  compact: "look-v2:h-(--size-control-md) look-v2:py-1 py-1.5",
};

const HEAD_PADDING: Record<Density, string> = {
  default: "look-v2:h-(--size-control-md) look-v2:py-0 py-2",
  compact: "look-v2:h-(--size-control-md) look-v2:py-0 py-1.5",
};

export interface DataTableColumn<Row> {
  id: string;
  header: ReactNode;
  cell: (row: Row) => ReactNode;
  hideBelow?: HideBelow;
  align?: "left" | "right";
  /** Extra classes for this column's cells, e.g. a width or `whitespace-nowrap`. */
  className?: string;
  /** Extra classes for this column's header, e.g. `look-v2:hidden` to match its cells. */
  headerClassName?: string;
  /** For cells holding their own controls (copy buttons, menus): a click on a control does not open the row, the rest of the cell does. */
  interactive?: boolean;
  /** Makes the header a sort toggle for this key (needs the table's `sort` and `onSort`). */
  sortKey?: string;
}

/** Checkbox column: the row toggles on click, shift-click extends the range (see `useRowSelection`). */
export interface DataTableSelection {
  selectedIds: Set<string>;
  onToggle: (id: string, shiftKey: boolean) => void;
  onToggleAll: () => void;
  /** Accessible name for a row's checkbox. */
  rowLabel?: (id: string) => string;
  /** Adds a Clear button to the `bulkActions` bar. */
  onClear?: () => void;
  /** Disables Clear while a bulk action runs. */
  busy?: boolean;
}

export function BulkActionBar({ count, selection, children }: { count: number; selection: DataTableSelection; children: ReactNode }) {
  return (
    // The full-width strip only centres the bar: it lets clicks through to the rows under it, the bar itself takes them.
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-4">
      <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 shadow-lg look-v2:gap-1 look-v2:px-1.5 look-v2:py-1 look-v2:shadow-(--shadow-md)">
        <span className="px-1 text-sm font-medium text-foreground look-v2:font-normal look-v2:text-subtle-foreground">{count} selected</span>
        {children}
        {selection.onClear && (
          <Button size="sm" variant="ghost" onClick={selection.onClear} disabled={selection.busy}>
            <X className="h-4 w-4" /> Clear
          </Button>
        )}
      </div>
    </div>
  );
}

/** Sort toggle for a table header: a click on the active column flips its direction, any other column starts ascending. */
export function SortHeader<Key extends string>({ label, sortKey, sort, onSort, className }: {
  label: ReactNode;
  sortKey: Key;
  sort: DataTableSort<Key> | null | undefined;
  onSort: (next: DataTableSort<Key>) => void;
  className?: string;
}) {
  const active = sort?.key === sortKey;
  const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={() => onSort({ key: sortKey, dir: active && sort.dir === "asc" ? "desc" : "asc" })}
      // A <button> resets the case and tracking it would inherit, so a sortable header would read unlike its neighbours.
      className={cn("group/sort inline-flex max-w-full items-center gap-1 [letter-spacing:inherit] [text-transform:inherit] transition-colors hover:text-foreground", active && "text-foreground", className)}
    >
      <span className="truncate">{label}</span>
      <Icon className={cn("size-3 shrink-0", active ? "opacity-100" : "opacity-0 group-hover/sort:opacity-60")} />
    </button>
  );
}

const SKELETON_WIDTHS = ["w-32", "w-20", "w-24", "w-16"];

export const LIST_SKELETON_ROWS = 5;

/**
 * The dashboard's list table. Layout, density and colours live here, so the designer changes
 * one file. Phones show the columns without `hideBelow` plus `mobileDetail` under the first one.
 */

/**
 * How many header cells show. A column can be hidden by the look or the width, and a row that spans the table (empty,
 * loading, error) must span exactly those: spanning the hidden ones too adds columns with no header cell, so the
 * header's background stops short of the frame.
 */
function useShownColumnCount({ headRow, total, headerShown }: { headRow: RefObject<HTMLTableRowElement | null>; total: number; headerShown: boolean }): number {
  const [count, setCount] = useState(total);
  const newLook = useIsNewLook();
  useLayoutEffect(() => {
    const row = headRow.current;
    if (!row) return;
    const measure = () => setCount([...row.children].filter((cell) => getComputedStyle(cell).display !== "none").length || total);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [headRow, total, newLook, headerShown]);
  return count;
}

const ROW_RULE = "border-b border-border transition-colors look-v2:border-[hsl(var(--border-subtle))]";

export function DataTable<Row>({
  columns,
  rows: allRows,
  pageSize,
  pageResetKey,
  rowKey,
  onRowClick,
  rowOpens,
  activeRowKey,
  onRowHover,
  mobileDetail,
  loading = false,
  stale = false,
  skeletonRows = LIST_SKELETON_ROWS,
  rowChevron = true,
  rowClassName,
  expandedRow,
  selection,
  bulkActions,
  sort,
  onSort,
  focusableRows = false,
  onRowKeyDown,
  empty,
  error,
  footer,
  scrollFooter,
  scrollRef,
  windowed,
  stickyHeader: stickyHeaderProp = true,
  maxHeight,
  density: densityProp = "default",
  fitsPhone = false,
  className,
}: {
  columns: DataTableColumn<Row>[];
  rows: Row[];
  /** Draws the rows this many at a time, with pagination under the table, for a long list that is already loaded. */
  pageSize?: number;
  /** With `pageSize`: a change of this (a tab, a filter) goes back to the first page, as a sort change does. */
  pageResetKey?: string;
  rowKey: (row: Row) => string;
  onRowClick?: (row: Row) => void;
  /** Rows this returns false for have no click action: no pointer, hover or chevron, so they do not look openable. */
  rowOpens?: (row: Row) => boolean;
  /** The row whose drawer is open, marked like a selected one so the page shows what the drawer is about. */
  activeRowKey?: string | null;
  /** Fired when the pointer enters a row, e.g. to prefetch what its drawer will show. */
  onRowHover?: (row: Row) => void;
  /** Phone-only line under the first column: the facts its hidden columns would have shown. */
  mobileDetail?: (row: Row) => ReactNode;
  loading?: boolean;
  /** The rows are the previous query's, shown while the next one loads: dimmed and marked busy. */
  stale?: boolean;
  /** How many placeholder rows a first load draws. */
  skeletonRows?: number;
  empty: ListEmptyState;
  /** Shown in place of the rows once loading ends. */
  error?: { message: ReactNode; onRetry?: () => void; retryLabel?: string };
  /** Under the table and outside its scroll area, e.g. pagination or `LoadMore`. */
  footer?: ReactNode;
  /** Under the rows and inside the scroll area, e.g. an infinite-scroll sentinel observed against `scrollRef`. */
  scrollFooter?: ReactNode;
  scrollRef?: Ref<HTMLDivElement>;
  /**
   * For an endless list that keeps every loaded row (logs, an infinite scroll): mounts only the rows in view plus a
   * margin, and keeps the rest reachable by scrolling. `estimateRowHeight` is the first guess before a row is measured.
   * Not with `expandedRow`.
   */
  windowed?: { estimateRowHeight: number };
  /** On by default; the header sticks to the top of the table's scroll area. */
  stickyHeader?: boolean;
  /** Caps the scroll area's height (any CSS length), e.g. `"60vh"`. */
  maxHeight?: string;
  density?: Density;
  /** False when the rows carry their own actions column, which already reads as "open". */
  rowChevron?: boolean;
  /** Per-row classes, e.g. `[&>td]:align-top` for rows whose cells wrap to several lines. */
  rowClassName?: (row: Row) => string | undefined;
  /** Full-width panel under a row (e.g. an expanded detail); return null to show none. */
  expandedRow?: (row: Row) => ReactNode;
  selection?: DataTableSelection;
  /** Actions for the selected rows, shown in a floating bar while any are selected (needs `selection`). */
  bulkActions?: (selectedCount: number) => ReactNode;
  sort?: DataTableSort | null;
  onSort?: (next: DataTableSort) => void;
  /** Rows join the tab order (Enter runs `onRowClick`) and carry `data-row-key`, for keyboard-driven lists. Implied by `onRowKeyDown`. */
  focusableRows?: boolean;
  /** Keys pressed on a focused row, e.g. single-letter shortcuts for its actions. */
  onRowKeyDown?: (row: Row, event: KeyboardEvent<HTMLTableRowElement>) => void;
  /** On a phone the table fits its frame instead of scrolling sideways: `hideBelow` columns drop and the rest share the width. */
  fitsPhone?: boolean;
  className?: string;
}) {
  const { list: overrides } = useRecipeOverrides();
  const paging = usePagedRows(allRows, pageSize ?? Math.max(allRows.length, 1), `${pageResetKey ?? ""}|${sort ? `${sort.key}:${sort.dir}` : ""}`);
  const rows = pageSize ? paging.paged : allRows;
  const density = overrides?.density ?? densityProp;
  const stickyHeader = overrides?.stickyHeader ?? stickyHeaderProp;
  // A row that ends in its own button (a headerless control column: connect, fix) has no chevron beside it.
  const endsInButton = columns.at(-1)?.header === "" && !!columns.at(-1)?.interactive;
  const chevron = !!onRowClick && rowChevron && !endsInButton;
  const headRow = useRef<HTMLTableRowElement>(null);
  const span = useShownColumnCount({ headRow, total: columns.length + (chevron ? 1 : 0) + (selection ? 1 : 0), headerShown: loading || !!error || rows.length > 0 });
  // While placeholders stand in for the rows, "Select all" has nothing on screen to act on: on a first load it did nothing (people
  // clicked it again and again), and during a refetch it ticked the previous view's hidden rows under a bulk Disconnect.
  const rowsShown = !loading && !error && rows.length > 0;
  const allSelected = !!selection && rowsShown && rows.every((row) => selection.selectedIds.has(rowKey(row)));
  const someSelected = !!selection && rowsShown && rows.some((row) => selection.selectedIds.has(rowKey(row)));
  const clickRow = (row: Row, event: MouseEvent<HTMLTableRowElement>) => {
    if (onRowClick) return onRowClick(row);
    // With selection and no row action, the whole row is the checkbox; its own controls keep their clicks.
    if (selection && !(event.target as HTMLElement).closest("button, a")) selection.onToggle(rowKey(row), event.shiftKey);
  };
  const rowsClickable = !!onRowClick || !!selection;
  const rowsFocusable = focusableRows || !!onRowKeyDown;
  const keyDownRow = (row: Row, event: KeyboardEvent<HTMLTableRowElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" && onRowClick && (rowOpens?.(row) ?? true)) {
      event.preventDefault();
      onRowClick(row);
      return;
    }
    onRowKeyDown?.(row, event);
  };

  const cellPadding = CELL_PADDING[density];
  const headPadding = HEAD_PADDING[density];
  const showError = !loading && !!error;
  const showEmpty = !loading && !error && rows.length === 0;
  const frameRef = useRef<HTMLDivElement | null>(null);
  useViewWidthVar(frameRef);
  // An infinite-scroll footer observes the frame, so a table that loads by scrolling always scrolls inside.
  const frameScroll = useFrameScroll(frameRef, !!scrollRef || !!maxHeight);
  const attachFrame = useComposedRefs(frameRef, scrollRef);
  const selectedCount = selection?.selectedIds.size ?? 0;
  const drawnRows = repeatForLab(rows, overrides?.repeatRows);
  const windowing = useWindowedRows({ count: drawnRows.length, frame: frameRef, framed: frameScroll === "frame", getKey: (index) => (overrides?.repeatRows ? `${rowKey(drawnRows[index])}-${index}` : rowKey(drawnRows[index])), estimateSize: windowed?.estimateRowHeight ?? 40, enabled: !!windowed && !expandedRow && !loading && !error });
  const shownRows = windowing.indexes ? windowing.indexes.map((index) => ({ row: drawnRows[index], index })) : drawnRows.map((row, index) => ({ row, index }));

  return (
    // Under the new look the frame hugs its rows, so a footer (pagination) sits under the last one; past the free height it
    // shrinks and scrolls inside, even when the page stretches it (`flex-1`).
    <div data-slot="data-table" className={cn("flex min-h-0 min-w-0 flex-col overflow-clip rounded-lg border border-border bg-card look-v2:in-data-[slot=section]:border-0 look-v2:flex-initial", dataTableOverrideClass(overrides), className, showEmpty && "border-0 bg-transparent")}>
      <div ref={attachFrame} className={cn("scrollbar-subtle min-h-0 flex-1", frameScroll === "page" ? "overflow-visible" : "overflow-auto overscroll-x-none", frameScroll === "follow" && FOLLOWED_FRAME)} style={maxHeight ? { maxHeight } : undefined}>
        {/* Under the new look the columns share the width evenly (fixed layout) down to `MIN_COLUMN_REM`, then the table
            scrolls; a column without a header (an icon, a row button, the row menu) keeps the width its cells declare.
            A phone lays the table out at its content's full width and scrolls: at `w-full` the browser squeezes columns
            below their content to keep the table narrow, and the cells' overflow then clips them. */}
        {/* Nothing to list: the empty state stands alone, with no column headers above it. */}
        {showEmpty ? (
          <div data-empty-row className="px-4">
            <InView><EmptyState size="section" {...empty} /></InView>
          </div>
        ) : (
          <table className={cn("w-full text-left look-v2:md:min-w-(--table-min-md) look-v2:lg:min-w-(--table-min-lg) look-v2:xl:min-w-(--table-min-xl)", TABLE_LAYOUT[fitsPhone ? "fits" : "scrolls"], selection && SELECTION_COLUMN_WIDTH)} style={minTableWidths({ columns, chevron, selection: !!selection })} aria-busy={stale || undefined}>
            <thead className={cn("[&_th]:bg-card look-v2:[&_th]:bg-muted look-v2:[&_th>*]:align-middle", stickyHeader && HEADER_STYLE[frameScroll])}>
              {/* A sticky header draws its rule with the shadow above, so under the new look its row border would double it. */}
              <tr ref={headRow} className={cn("border-b border-border type-eyebrow look-v2:[&>th]:[font-weight:inherit]", stickyHeader && "look-v2:border-b-0")}>
                {selection && (
                  <th
                    className={cn("w-(--selection-col) pl-4 pr-0 look-v2:[&>button]:block", rowsShown && "cursor-pointer", headPadding)}
                    onClick={(event) => {
                      if (rowsShown && event.target === event.currentTarget) selection.onToggleAll();
                    }}
                  >
                    <Checkbox checked={allSelected || (someSelected && "indeterminate")} disabled={!rowsShown} onCheckedChange={selection.onToggleAll} aria-label="Select all on this page" />
                  </th>
                )}
                {columns.map((column) => (
                  <th
                    key={column.id}
                    className={cn(
                      "px-4 look-v2:px-2",
                      headPadding,
                      column.align === "right" && "text-right",
                      column.hideBelow && HIDE_BELOW[column.hideBelow],
                      phoneScrolls(column, fitsPhone),
                      isUntitled(column) && (/(^|\s)w-/.test(column.className ?? "") ? column.className : "look-v2:md:w-24"),
                      column.headerClassName,
                    )}
                  >
                    {/* The cut happens inside the cell: a clipping cell would also clip the rule a stuck header draws above it. */}
                    <div className="look-v2:truncate">
                      {column.sortKey && onSort ? <SortHeader label={column.header} sortKey={column.sortKey} sort={sort} onSort={onSort} className={cn(column.align === "right" && "flex-row-reverse")} /> : column.header}
                    </div>
                  </th>
                ))}
                {chevron && <th className={cn("w-8 px-2", headPadding)} />}
              </tr>
            </thead>
            {/* The last row drops its rule under the new look: the table frame or the footer already draws that line. A row's
                own button is outlined there: the brand colour is the screen's main action, and a row has one colour, except a
                button marked data-keep-fill (Manage on a managed ad account). The
                empty state keeps its filled button: with no rows it is the screen's main action. */}
            <tbody className={cn("look-v2:[&_td>*]:align-middle look-v2:[&>tr:last-child]:border-b-0 look-v2:[&>tr:not([data-empty-row])_[data-variant=default]:not([data-keep-fill])]:border look-v2:[&>tr:not([data-empty-row])_[data-variant=default]:not([data-keep-fill])]:border-input look-v2:[&>tr:not([data-empty-row])_[data-variant=default]:not([data-keep-fill])]:bg-card! look-v2:[&>tr:not([data-empty-row])_[data-variant=default]:not([data-keep-fill])]:text-foreground! look-v2:[&>tr:not([data-empty-row])_[data-variant=default]:not([data-keep-fill]):hover]:bg-accent!", stale && "pointer-events-none animate-pulse opacity-60")}>
              {loading && Array.from({ length: skeletonRows }, (_, index) => (
                <tr key={`skeleton-${index}`} className="animate-pulse border-b border-border" aria-busy="true">
                  {selection && <td className={cn("pl-4 pr-0", cellPadding)}><div className="h-4 w-4 rounded-sm bg-neutral-fill" /></td>}
                  {columns.map((column, columnIndex) => (
                    <td key={column.id} className={cn("px-4", cellPadding, column.hideBelow && HIDE_BELOW[column.hideBelow], phoneScrolls(column, fitsPhone), column.headerClassName)}>
                      <div className={cn("h-3 rounded-sm bg-neutral-fill", SKELETON_WIDTHS[columnIndex % SKELETON_WIDTHS.length])} />
                    </td>
                  ))}
                  {chevron && <td />}
                </tr>
              ))}
              {showError && (
                <tr className="border-b border-border">
                  <td colSpan={span} className="px-4">
                    <InView><ErrorState message={error.message} onRetry={error.onRetry} retryLabel={error.retryLabel} /></InView>
                  </td>
                </tr>
              )}
              {windowing.padTop > 0 && <tr aria-hidden="true" data-window-pad="" style={{ height: windowing.padTop }}><td colSpan={span} className="p-0" /></tr>}
              {!loading && !error && shownRows.map(({ row, index }) => {
                const id = rowKey(row);
                const selected = !!selection?.selectedIds.has(id);
                const active = id === activeRowKey;
                const expanded = expandedRow?.(row);
                const hasExpanded = expanded != null && expanded !== false;
                const clickable = rowsClickable && (rowOpens?.(row) ?? true);
                return (
                  <Fragment key={overrides?.repeatRows ? `${id}-${index}` : id}>
                  <tr
                    ref={windowing.measure}
                    data-index={windowing.measure ? index : undefined}
                    onClick={clickable ? (event) => clickRow(row, event) : undefined}
                    onMouseEnter={onRowHover ? () => onRowHover(row) : undefined}
                    tabIndex={rowsFocusable ? 0 : undefined}
                    data-row-key={rowsFocusable ? id : undefined}
                    data-opens-detail={onRowClick && clickable ? "" : undefined}
                    aria-current={active || undefined}
                    onKeyDown={rowsFocusable ? (event) => keyDownRow(row, event) : undefined}
                    className={cn(
                      ROW_RULE,
                      // The panel under the row belongs to it, so the line closes the pair, not the row.
                      hasExpanded && "border-b-0",
                      rowsFocusable && "outline-hidden focus-visible:bg-row-selected focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      clickable && "cursor-pointer",
                      selection && "select-none",
                      selected || active ? "bg-row-selected" : clickable && "hover:bg-muted/50 look-v2:hover:bg-accent active:bg-foreground/10",
                      rowClassName?.(row),
                    )}
                  >
                    {selection && (
                      // The whole cell toggles: a click just beside the 16px box would otherwise open the row.
                      <td
                        className={cn("cursor-pointer pl-4 pr-0 look-v2:[&>button]:block", cellPadding)}
                        onClick={(event) => {
                          event.stopPropagation();
                          selection.onToggle(id, event.shiftKey);
                        }}
                      >
                        <Checkbox
                          checked={selected}
                          aria-label={selection.rowLabel?.(id) ?? "Select row"}
                          onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            selection.onToggle(id, event.shiftKey);
                          }}
                        />
                      </td>
                    )}
                    {columns.map((column, index) => (
                      <td
                        key={column.id}
                        onClick={column.interactive ? keepControlClick : undefined}
                        className={cn(
                          "px-4 text-sm text-foreground look-v2:px-2 look-v2:type-body-14",
                          // Under the new look no cell wraps: what does not fit its column ends in an ellipsis and
                          // chips stay on one line. On a phone a cell is capped instead, since the table scrolls there.
                          "look-v2:max-w-72 look-v2:truncate look-v2:md:max-w-none look-v2:[&_.flex-wrap]:flex-nowrap",
                          // The cell's ellipsis only reaches its own text: a chip, pill or row inside it is held to its width
                          // so that one ends in its own ellipsis instead of being cut mid-word. A state pill beside a name
                          // keeps its width and the name takes the ellipsis.
                          "look-v2:[&>*]:max-w-full! look-v2:[&_[data-slot=status-pill]]:shrink-0",
                          cellPadding,
                          column.align === "right" && "text-right",
                          column.hideBelow && HIDE_BELOW[column.hideBelow],
                          phoneScrolls(column, fitsPhone),
                          column.className,
                        )}
                      >
                        {column.cell(row)}
                        {index === 0 && mobileDetail && <div className="mt-0.5 text-xs text-muted-foreground md:hidden look-v2:hidden">{mobileDetail(row)}</div>}
                      </td>
                    ))}
                    {chevron && (
                      <td className={cn("px-2 text-muted-foreground", cellPadding)}>
                        {clickable && <ChevronRight className="h-4 w-4" />}
                      </td>
                    )}
                  </tr>
                  {hasExpanded && (
                    <tr className={ROW_RULE}>
                      <td colSpan={span} className="px-4 pt-0 pb-3 look-v2:px-2">{expanded}</td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
              {windowing.padBottom > 0 && <tr aria-hidden="true" data-window-pad="" style={{ height: windowing.padBottom }}><td colSpan={span} className="p-0" /></tr>}
            </tbody>
          </table>
        )}
        {scrollFooter}
      </div>
      {pageSize ? <Pagination page={paging.page} pages={paging.pages} total={paging.total} limit={paging.pageSize} onPageChange={paging.setPage} className={PAGINATION_FOOTER_CLASS} /> : null}
      {footer}
      {bulkActions && selection && selectedCount > 0 && (
        <BulkActionBar count={selectedCount} selection={selection}>{bulkActions(selectedCount)}</BulkActionBar>
      )}
    </div>
  );
}
