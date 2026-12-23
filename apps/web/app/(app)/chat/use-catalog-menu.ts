'use client';

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ChatCatalog } from '@madison/core/madison';
import { MADISON_QUERY_KEY } from '../paged-list';
import { readCatalog } from './chat-api';
import { applyPick, EMPTY_CATALOG, findTrigger, matchCatalog, type CatalogEntry, type CatalogTrigger } from './catalog-tokens';

const CATALOG_FRESH_MS = 60_000;

/** Empty while it loads and when it cannot be read: the menus then stay closed and text shows as typed. */
export function useCatalog(): ChatCatalog {
  const query = useQuery({
    queryKey: [...MADISON_QUERY_KEY, 'chat', 'catalog'],
    queryFn: readCatalog,
    staleTime: CATALOG_FRESH_MS,
    retry: false,
  });
  return query.data ?? EMPTY_CATALOG;
}

/** What the menu needs of the field it is attached to; offsets count characters of the field's value. */
export interface MenuField {
  focus: () => void;
  setCaret: (offset: number) => void;
  contains: (node: Node) => boolean;
}

export interface CatalogMenuState {
  open: boolean;
  kind: CatalogTrigger['kind'];
  entries: CatalogEntry[];
  activeIndex: number;
  listId: string;
  optionId: (index: number) => string;
  fieldRef: RefObject<MenuField | null>;
  setActive: (index: number) => void;
  pick: (entry: CatalogEntry) => void;
  dismiss: () => void;
}

const triggerKey = (trigger: CatalogTrigger) => `${trigger.kind}:${trigger.start}`;
const unmodified = (event: KeyboardEvent) => !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;

/** `field` goes on the `TokenField`, beside its value; a key handler of your own calls `field.onKeyDown` first and stops if it prevented the default. `menu` goes to `CatalogMenu`. */
export function useCatalogMenu({ value, onValueChange }: { value: string; onValueChange: (value: string) => void }) {
  const catalog = useCatalog();
  const fieldRef = useRef<MenuField>(null);
  const listId = useId();
  const [caret, setCaret] = useState(0);
  const [afterPill, setAfterPill] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [highlight, setHighlight] = useState({ key: '', index: 0 });
  const caretAfterPick = useRef<number | null>(null);

  // The field puts the caret at the end when it is given a new value.
  useLayoutEffect(() => {
    if (caretAfterPick.current === null) return;
    fieldRef.current?.setCaret(caretAfterPick.current);
    caretAfterPick.current = null;
  }, [value]);

  const at = Math.min(caret, value.length);
  const trigger = focused && !afterPill ? findTrigger({ text: value, caret: at }) : null;
  const entries = trigger ? matchCatalog({ catalog, trigger }) : [];
  const open = trigger !== null && entries.length > 0 && dismissed !== triggerKey(trigger);
  const highlightKey = trigger ? `${triggerKey(trigger)}:${trigger.query}` : '';
  const activeIndex = highlight.key === highlightKey ? Math.min(highlight.index, entries.length - 1) : 0;
  const optionId = (index: number) => `${listId}-option-${index}`;

  const follow = (draft: { text: string; caret: number; afterPill: boolean }) => {
    setCaret(draft.caret);
    setAfterPill(draft.afterPill);
    if (!findTrigger(draft)) setDismissed(null);
  };
  const setActive = (index: number) => setHighlight({ key: highlightKey, index });
  const dismiss = () => {
    if (trigger) setDismissed(triggerKey(trigger));
  };
  const pick = (entry: CatalogEntry) => {
    if (!trigger) return;
    const next = applyPick({ text: value, trigger, token: entry.token });
    caretAfterPick.current = next.caret;
    setCaret(next.caret);
    setAfterPill(false);
    onValueChange(next.text);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!open || event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((activeIndex + (event.key === 'ArrowDown' ? 1 : entries.length - 1)) % entries.length);
    } else if ((event.key === 'Enter' || event.key === 'Tab') && unmodified(event)) {
      event.preventDefault();
      pick(entries[activeIndex]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      dismiss();
    }
  };

  const field = {
    ref: fieldRef,
    onValueChange,
    onCaretChange: follow,
    onKeyDown,
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
    'aria-autocomplete': 'list' as const,
    'aria-haspopup': 'listbox' as const,
    'aria-controls': open ? listId : undefined,
    'aria-activedescendant': open ? optionId(activeIndex) : undefined,
  };
  const menu: CatalogMenuState = {
    open,
    kind: trigger?.kind ?? 'command',
    entries,
    activeIndex,
    listId,
    optionId,
    fieldRef,
    setActive,
    pick,
    dismiss,
  };
  return { field, menu };
}
