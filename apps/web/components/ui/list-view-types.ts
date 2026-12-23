import type { ComponentProps, ReactNode } from "react";
import type { LucideIcon } from "@/components/ui/icons";
import type { ConfirmOptions } from "@/components/ui/confirm-dialog";
import type { DataTable, DataTableColumn, DataTableSort } from "@/components/ui/DataTable";
import type { EmptyStateAction, ListEmptyState } from "@/components/ui/empty-state";
import type { FilterOption } from "@/components/ui/filter-dropdown";
import type { Pagination } from "@/components/ui/pagination";
import type { ListViewMode } from "@/components/ui/list-view-grid";
import type { DetailSize } from "@/components/ui/detail-view-types";

export interface ListViewAction {
  label: string;
  /** Replaces `label` on phones, e.g. "Buy" for "Buy a number". */
  shortLabel?: string;
  /** Leaves the button out on phones, for an action that needs a desktop (a CSV import). */
  hideOnPhone?: boolean;
  icon?: LucideIcon;
  /**
   * Under the new look, `icon` shows only the icon with the label as its tooltip, and `text` drops the icon.
   */
  display?: "icon" | "text";
  /** With `href` too, `onClick` runs once the page is interactive and `href` takes a click made before that. */
  onClick?: () => void;
  href?: string;
  disabled?: boolean;
  /** A small count pill after the label, e.g. pending invites. */
  count?: number;
  /** Spins and disables the button while the action runs, e.g. a Refresh. */
  loading?: boolean;
  /**
   * Takes a click made before hydration (components/ui/early-click-script): the button spins until the page calls
   * `useEarlyClick` with this id, which runs the action. For a page's main action, which slow devices show seconds early.
   */
  earlyClick?: string;
}

/** Runs `onClick`, or navigates to `href`; with neither and `disabled` it is a note in the menu. */
export interface ListViewRowAction {
  label: string;
  icon?: LucideIcon;
  onClick?: () => void | Promise<void>;
  href?: string;
  disabled?: boolean;
  /** A muted line under the label, e.g. why the action is disabled. */
  hint?: string;
  destructive?: boolean;
  /** Asks first through `useConfirm()`; a destructive action gets the danger tone. */
  confirm?: Omit<ConfirmOptions, "tone">;
}

/** `false`, `null` and `undefined` entries are skipped, so a page can write `canManage && { ... }`. */
export type ListViewRowActions<Row> = (row: Row) => Array<ListViewRowAction | false | null | undefined>;

interface FilterBase {
  id: string;
  searchable?: boolean;
  /** Draws no dropdown but keeps narrowing, so a value from the URL still applies while there is nothing to pick between. */
  hidden?: boolean;
}

/** Narrows when `value` differs from `defaultValue` (the first option, the "All" one, unless set). */
export interface ListViewSingleFilter<Row> extends FilterBase {
  multiple?: false;
  /** What it narrows by ("Platform"), read before the value by screen readers. */
  name?: string;
  /** Shown before the value ("Source:"), for a filter whose options alone don't say what they pick. */
  prefix?: string;
  value: string;
  onChange: (value: string) => void;
  options: FilterOption[];
  defaultValue?: string;
  /** Client-side test while the filter narrows; leave it out when the server filters. */
  match?: (row: Row, value: string) => boolean;
}

/** Narrows while any value is picked. */
export interface ListViewMultiFilter<Row> extends FilterBase {
  multiple: true;
  label: string;
  values: string[];
  onValuesChange: (values: string[]) => void;
  options: FilterOption[];
  match?: (row: Row, values: string[]) => boolean;
}

export type ListViewFilter<Row> = ListViewSingleFilter<Row> | ListViewMultiFilter<Row>;

/** Controlled (the page owns the query, e.g. to send it to the server) or local with `match`, which gets the query trimmed and lowercased. */
export type ListViewSearch<Row> = { placeholder?: string } & (
  | { value: string; onChange: (value: string) => void; match?: (row: Row, query: string) => boolean }
  | { value?: never; onChange?: never; match: (row: Row, query: string) => boolean }
);

/** Local sort from `compare` (ascending; the recipe flips it), or controlled when the server sorts. */
export type ListViewSort<Row> =
  | { initial: DataTableSort; compare: Record<string, (a: Row, b: Row) => number> }
  | { value: DataTableSort | null; onChange: (next: DataTableSort) => void };

export interface ListViewSelection<Row> {
  rowLabel?: (row: Row) => string;
  bulkActions: (selection: { rows: Row[]; clear: () => void }) => ReactNode;
  /** Disables Clear while a bulk action runs. */
  busy?: boolean;
  /** Clears the selection when it changes, e.g. the server-side query the rows came from. */
  scope?: string;
  /** Row keys gone for good (deleted, disconnected): they leave the selection, so a row that comes back later is not ticked. Pass a stable array (state): a new array is a new drop. */
  drop?: readonly string[];
}

export interface ListViewDetail<Row> {
  title: (row: Row) => ReactNode;
  description?: (row: Row) => ReactNode;
  render: (row: Row) => ReactNode;
  size?: DetailSize;
}

/** A row opens either through a page-owned click (navigate, a custom drawer) or a `detail` sheet the recipe opens. */
type ListViewRowOpen<Row> =
  | { onRowClick?: (row: Row) => void; detail?: never }
  | { detail: ListViewDetail<Row>; onRowClick?: never };

/** One section per group (a table unless `renderGroup` draws it), in `order` (keys not in it follow in row order); groups with no rows are left out unless `emptyGroup` is set. */
export interface ListViewGroupBy<Row> {
  key: (row: Row) => string;
  /** The section's heading, e.g. a profile name with its own actions. */
  label: (key: string) => ReactNode;
  order?: string[];
  /** Keeps a group from `order` with no rows, showing this under its heading instead of a table. */
  emptyGroup?: ReactNode;
  /** Draws a group's rows itself (e.g. a grid of cards) instead of a table. */
  renderGroup?: (rows: Row[], key: string) => ReactNode;
}

export interface ListViewGrid<Row> {
  card: (row: Row) => ReactNode;
  /** Opening a card shows it in a detail drawer beside the grid: a click on another card swaps that drawer instead of closing it. */
  opensDetail?: boolean;
  defaultView?: ListViewMode;
  view?: ListViewMode;
  onViewChange?: (view: ListViewMode) => void;
}

export type ListViewProps<Row> = ListViewBaseProps<Row> & ListViewRowOpen<Row>;

/** The header a parent page hands to the list it renders, so the list draws it in its own header row. */
export type ListViewHeader = Pick<ListViewBaseProps<unknown>, "title" | "description" | "primaryAction" | "secondaryActions" | "notice">;

interface ListViewBaseProps<Row> {
  /** Leave it out for a list embedded under a page's own header: no header row, so no count or header actions either. */
  title?: string;
  /** Shown beside the title once loading ends; defaults to the number of rows, `null` hides it (rows loaded in pages). */
  count?: number | null;
  description?: ReactNode;
  primaryAction?: ListViewAction;
  secondaryActions?: ListViewAction[];
  /** A page-owned control after the header actions, at the right end, e.g. Ads' "Manage" for an ad account by Zernio. */
  headerAction?: ReactNode;

  rows: Row[];
  rowKey: (row: Row) => string;
  loading?: boolean;
  /** Keeps the previous rows dimmed under a progress bar while a refetch runs (`Refreshing`). */
  refreshing?: boolean;
  error?: ReactNode;
  onRetry?: () => void;
  /** The error state's button label when `onRetry` does something other than refetch (default "Retry"). */
  retryLabel?: string;

  search?: ListViewSearch<Row>;
  filters?: ListViewFilter<Row>[];
  /** Always-visible toolbar pickers after the search (a period or profile picker). */
  controls?: ReactNode;
  /** Right-aligned toolbar items (view toggles). */
  trailing?: ReactNode;
  /** Keeps search and filters on screen with no rows, for a filter that picks which list the server returns (Keywords or Negatives). */
  keepToolbar?: boolean;
  /** Under the header, above the toolbar: a banner or card about the whole list (a billing gate, pricing). */
  notice?: ReactNode;

  columns: DataTableColumn<Row>[];
  /** See `DataTable` `density`: `compact` for a list inside a drawer tab. */
  density?: ComponentProps<typeof DataTable>["density"];
  /** Phone-only line under the first column: the facts its hidden columns would have shown. */
  mobileDetail?: (row: Row) => ReactNode;
  /** See `DataTable` `fitsPhone`. */
  fitsPhone?: boolean;
  /** See `DataTable` `windowed`: only the rows in view are mounted, for rows heavy enough that a page of 100 is thousands of nodes. */
  windowed?: ComponentProps<typeof DataTable>["windowed"];
  sort?: ListViewSort<Row>;
  /** Selection and bulk actions apply to the flat view; a grouped view leaves them out. */
  selection?: ListViewSelection<Row>;
  /** Draws the rows as one table per group instead of a single table. */
  groupBy?: ListViewGroupBy<Row>;
  /**
   * Adds a list/grid switch to the top row and draws each row as `card` in the grid view (`PlatformCard`,
   * `ConnectionCard`). The recipe keeps the view unless the page owns it (`view` with `onViewChange`).
   */
  grid?: ListViewGrid<Row>;
  /** Replaces the table with page-owned content while the page shows something that is not a list of records (a grid of connect cards); the header, notice and toolbar stay. */
  body?: ReactNode;
  rowActions?: ListViewRowActions<Row>;
  /** Swaps the row's actions menu for a spinner while an action on it runs. */
  rowBusy?: (row: Row) => boolean;
  /** Names the row in its actions menu ("Actions for Acme ads"), so each row's menu is told apart by screen readers. */
  rowLabel?: (row: Row) => string;
  /** Rows this returns false for have no click action, so they get no pointer or hover. */
  rowOpens?: (row: Row) => boolean;
  /** Runs while the pointer is on a row, e.g. to prefetch what opening it will show. */
  /** The row whose drawer the page has open (`onRowClick`), marked in the table; a `detail` sheet marks its own row. */
  activeRowKey?: string | null;
  onRowHover?: (row: Row) => void;
  /** Per-row classes, e.g. `[&>td]:align-top` for rows whose cells wrap to several lines. */
  rowClassName?: (row: Row) => string | undefined;
  /** Rows join the tab order and open with Enter, for lists worked from the keyboard. */
  focusableRows?: boolean;
  /** Content under a row (e.g. code snippets), shown while it returns something; the page owns which rows are open and draws its own toggle, so rows get no chevron. */
  expandedRow?: (row: Row) => ReactNode;

  empty: ListEmptyState;
  /** `action` replaces the default Clear filters button. */
  noResults?: { title?: string; message?: string; action?: EmptyStateAction };
  pagination?: ComponentProps<typeof Pagination>;
  /** Pages the narrowed rows locally when every row is loaded; leave it out when the server pages (`pagination`). */
  pageSize?: number;
  /** Shows a Load more button under the table; leave it out once every row is loaded. */
  loadMore?: () => void;
  /** Spins and disables Load more while the next page loads. */
  loadingMore?: boolean;
  /** Under the table instead of `pagination`, `pageSize` or `loadMore`. */
  footer?: ReactNode;
  /** Mounted after the list: the page's own drawers and dialogs. */
  children?: ReactNode;
}
