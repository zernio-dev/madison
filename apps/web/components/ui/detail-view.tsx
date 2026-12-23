"use client";

import { useState } from "react";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { DrawerBody } from "@/components/ui/drawer-shell";
import { SubNav } from "@/components/ui/sub-nav";
import { DetailBodyState, DetailFooter, DetailHeader, DetailSections, HeaderPlaceholder } from "@/components/ui/detail-view-parts";
import type { DetailViewContent, DetailViewProps, DetailViewTab } from "@/components/ui/detail-view-types";
import { useRecipeOverrides } from "@/components/ui/recipe-overrides";
import { keepOpenForRowClicks, SwapIn, useShownWhileClosing } from "@/components/ui/drawer-swap";
import { DrawerStepPortal, useDrawerStepHostFor } from "@/components/ui/drawer-step";

/** The identity most items already carry, so a detail swaps with motion without each page passing `itemKey`. */
function idOf(item: unknown): string | undefined {
  if (typeof item !== "object" || item === null) return undefined;
  const { id, _id } = item as { id?: unknown; _id?: unknown };
  const key = id ?? _id;
  return typeof key === "string" || typeof key === "number" ? String(key) : undefined;
}

/** Holds the last item while the sheet slides out, and returns to the first tab each time it opens. */
function useShownItem<Item>({ open, item }: { open: boolean; item: Item | null | undefined }) {
  const shown = useShownWhileClosing({ open, item });
  const [wasOpen, setWasOpen] = useState(open);
  const [tab, setTab] = useState<string | null>(null);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setTab(null);
  }
  return { shown, tab, setTab };
}

function placeholderLabel<Item>({ loading, error, notFound }: DetailViewProps<Item>) {
  if (loading) return "Loading";
  if (error) return "Something went wrong";
  return notFound?.title ?? "Not found";
}

/** Untabbed sections beside tabs become the first tab, so the tabs always stand on the header's rule. */
function tabsOf(content: DetailViewContent): DetailViewTab[] {
  const tabs = content.tabs ?? [];
  if (tabs.length === 0 || !content.sections?.length) return tabs;
  return [{ value: "overview", label: "Overview", sections: content.sections }, ...tabs];
}


function DetailTabs({ tabs, active, onTab }: { tabs: DetailViewTab[]; active: DetailViewTab; onTab: (value: string) => void }) {
  return (
    <>
      {/* Phones wrap the tabs onto a second line instead of scrolling them out of sight. */}
      <SubNav className="min-w-0 overflow-x-auto border-b-0 [scrollbar-width:none] max-sm:flex-wrap max-sm:overflow-visible max-sm:[&>button]:px-2" items={tabs} value={active.value} onChange={onTab} />
      {active.actions && <div className="-mt-1 shrink-0 pb-1">{active.actions}</div>}
    </>
  );
}

function DetailBody({ content, active }: { content: DetailViewContent; active: DetailViewTab | undefined }) {
  const meta = content.footer?.placement !== "bottom" && content.footer?.meta;
  return (
    <>
      <DetailSections sections={active ? active.sections : content.sections} />
      {meta && <p className="type-caption">{meta}</p>}
    </>
  );
}

/**
 * THE dashboard detail drawer: a page passes the item and a `describe` that turns it into a
 * header (picture, title, state, description, id and chips, then the item's actions), sections
 * of facts and tabs standing on the header's rule; the recipe owns the sheet, layout, phone width,
 * loading, error and not-found states, confirms and busy buttons. A bottom bar is only for drawers
 * worked through one item after another (`footer.placement: "bottom"`). The page stays live behind
 * it: clicking another row shows that row, clicking anywhere else closes it. Opened while another drawer is open, it is a
 * step of that drawer instead.
 */
export function DetailView<Item>(props: DetailViewProps<Item>) {
  const { open, onClose, describe, loading, error } = props;
  const shownItem = useShownItem({ open, item: props.item });
  const { shown } = shownItem;
  const tab = props.tab ?? shownItem.tab;
  const setTab = props.onTabChange ?? shownItem.setTab;
  const content = shown ? describe(shown) : undefined;
  const headerContent = content ?? props.header;
  const showContent = content && !loading && !error;
  const tabs = content ? tabsOf(content) : [];
  const active = tabs.find((candidate) => candidate.value === tab) ?? tabs[0];
  const overrides = useRecipeOverrides().detail;
  const swapKey = shown ? (props.itemKey?.(shown) ?? idOf(shown)) : undefined;
  const host = useDrawerStepHostFor(open);
  const view = (onBack?: () => void) => (
    <>
      <SwapIn swapKey={swapKey} className="min-w-0 shrink-0">
        {headerContent
          ? <DetailHeader content={headerContent} onBack={onBack} tabs={showContent && active && <DetailTabs tabs={tabs} active={active} onTab={setTab} />} />
          : <HeaderPlaceholder loading={!!loading} label={placeholderLabel(props)} inStep={!!onBack} />}
      </SwapIn>
      <DrawerBody>
        <SwapIn swapKey={swapKey} className="min-w-0 space-y-(--sheet-gap)">
          {showContent ? <DetailBody content={content} active={active} /> : <DetailBodyState props={props} hasItem={!!content} />}
        </SwapIn>
      </DrawerBody>
      {showContent && content.footer?.placement === "bottom" && <DetailFooter footer={content.footer} />}
    </>
  );

  if (open && host === undefined) return <>{props.children}</>;
  if (host) {
    return (
      <>
        <DrawerStepPortal host={host} onBack={onClose}>{view(onClose)}</DrawerStepPortal>
        {props.children}
      </>
    );
  }

  return (
    <>
      <Sheet modal={false} open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
        <SheetContent
          size={overrides?.size ?? props.size ?? "lg"}
          onKeyDown={props.onKeyDown}
          onCloseAutoFocus={props.onCloseAutoFocus}
          onInteractOutside={keepOpenForRowClicks}
          /* A step opened from children sits outside this sheet's React tree, so focus moving into it must not close the detail. */
          onFocusOutside={(event) => event.preventDefault()}
          className="flex w-full flex-col gap-0 p-0"
        >
          {view()}
        </SheetContent>
      </Sheet>
      {props.children}
    </>
  );
}
