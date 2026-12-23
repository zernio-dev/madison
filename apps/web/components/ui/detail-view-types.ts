import type { ComponentProps, ReactNode } from "react";
import type { LucideIcon } from "@/components/ui/icons";
import type { ConfirmOptions } from "@/components/ui/confirm-dialog";
import type { SheetContent } from "@/components/ui/sheet";
import type { StatusPill } from "@/components/ui/status-pill";
import type { SubNavItem } from "@/components/ui/sub-nav";

/**
 * A detail informs beside the table it opened from, so it never takes `xl`: past `lg` it covers the rows people
 * compare it with. Only drawers people work in (FormView, an editor through DrawerShell) go wider.
 */
export type DetailSize = "md" | "lg";

type Skippable<T> = T | false | "" | null | undefined;

export interface DetailViewAction {
  label: string;
  /** In the header's icon group an action with an icon shows only the icon, with the label as its tooltip; a `primary` or footer action keeps its text. */
  icon?: LucideIcon;
  onClick?: () => void | Promise<void>;
  href?: string;
  disabled?: boolean;
  /** The item's main action: a filled button beside the title. Without one every text action is outlined. */
  primary?: boolean;
  /** In the header it goes in the "More actions" menu in the danger colour; in a bottom footer it sits apart on the left. */
  destructive?: boolean;
  /** Asks first through `useConfirm()`; a destructive action gets the danger tone. */
  confirm?: Omit<ConfirmOptions, "tone">;
  /** Drawn in place of the button: a shared control that opens its own menu ("Create or connect"). `label` still keys it. */
  render?: ReactNode;
}

export interface DetailViewField {
  label: ReactNode;
  /** Before the label. Give every field of a section an icon, or none of them. */
  icon?: LucideIcon;
  /** Empty values hide the row, so optional facts can be passed straight through. */
  value?: ReactNode;
  description?: ReactNode;
  /** Renders `value` (or this string when there is no value) as a click-to-copy id. */
  copy?: string;
}

export interface DetailViewSection {
  /** Needed when sections can reorder or appear conditionally; defaults to the index. */
  id?: string;
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** Label and value rows in a card. */
  fields?: Array<Skippable<DetailViewField>>;
  /** Free content under the fields: a table, a callout, a form. */
  content?: ReactNode;
}

export type DetailViewSections = Array<Skippable<DetailViewSection>>;

export interface DetailViewTab<T extends string = string> extends SubNavItem<T> {
  sections: DetailViewSections;
  /** Right of the tab bar while this tab is active, e.g. a search box. */
  actions?: ReactNode;
}

/** What the item is, drawn large above the title in its frame: a platform's app icon, a country's flag, or a glyph. */
export type DetailViewMedia = { platform: string } | { country: string | null } | { icon: LucideIcon };

/** Everything the sheet shows for one item, built by `describe`. */
export interface DetailViewContent {
  title: ReactNode;
  /** The item's picture above the title; prefer it to `leading`, so every drawer frames it the same way. */
  media?: DetailViewMedia;
  /** Above the title when `media` cannot say it (an avatar, a logo); drawn as given. */
  leading?: ReactNode;
  subtitle?: ReactNode;
  status?: ComponentProps<typeof StatusPill>;
  /** `full` shows the whole id instead of its last characters. */
  id?: { value: string; label?: string; full?: boolean };
  /** Outline chips under the title, beside the id: the item's kind, channels, labels. */
  chips?: ReactNode;
  actions?: Array<Skippable<DetailViewAction>>;
  /** Secondary actions folded into the header's "More actions" menu, above any destructive one. */
  more?: Array<Skippable<DetailViewAction>>;
  /** The body; beside `tabs` they become the first tab, "Overview". */
  sections?: DetailViewSections;
  tabs?: DetailViewTab[];
  footer?: {
    /** A caption, e.g. "Created 3 days ago": the body's last line, or the bottom bar's left side. */
    meta?: ReactNode;
    /** Shown with the header's actions, unless `placement` is `bottom`. */
    actions?: Array<Skippable<DetailViewAction>>;
    /** `bottom` keeps a bar under the body, for drawers worked through one item after another (approve, reject, next). */
    placement?: "bottom";
  };
}

export interface DetailViewProps<Item> {
  open: boolean;
  onClose: () => void;
  /** Kept on screen while the sheet slides out, so the page can clear it on close. */
  item: Item | null | undefined;
  describe: (item: Item) => DetailViewContent;
  /** The item's identity: when it changes while open (another row clicked), the content swaps with a short animation. Defaults to its `id` or `_id`; pass it for items keyed otherwise. */
  itemKey?: (item: Item) => string;
  /** The header while there is no item yet (loading, failed), for a title the page knows before the item arrives. */
  header?: Pick<DetailViewContent, "title" | "subtitle" | "leading">;
  /** Replaces the body with skeleton rows; with no item yet the header is a skeleton too, unless `header` is set. */
  loading?: boolean;
  error?: ReactNode;
  onRetry?: () => void;
  /** Shown when the sheet is open, not loading and there is no item (an id from a link that no longer exists). */
  notFound?: { title?: string; message?: string };
  size?: DetailSize;
  /** Controlled active tab, for a page that switches tabs itself (a button that opens a form tab). Uncontrolled it returns to the first tab on each open. */
  tab?: string;
  onTabChange?: (value: string) => void;
  /** Keys pressed anywhere in the sheet, e.g. single-letter shortcuts that act on the item or move to the next one. */
  onKeyDown?: ComponentProps<typeof SheetContent>["onKeyDown"];
  /** Call `preventDefault()` to place focus yourself on close, e.g. on the table row of the item last shown. */
  onCloseAutoFocus?: ComponentProps<typeof SheetContent>["onCloseAutoFocus"];
  /** Mounted after the sheet: dialogs or sheets stacked on top. */
  children?: ReactNode;
}
