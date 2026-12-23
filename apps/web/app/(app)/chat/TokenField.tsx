'use client';

import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type AriaAttributes,
  type ClipboardEvent,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type Ref,
} from 'react';
import { createPortal } from 'react-dom';
import type { ChatCatalog } from '@madison/core/madison';
import { cn } from '@/libs/utils/cn';
import { CatalogChip } from './CatalogChip';
import { segmentDraft, type CatalogEntry, type DraftPill } from './catalog-tokens';
import { offsetOf, pillHosts, readDraft, readSelection, settleCaret, showDraft, writeCaret } from './token-field-dom';
import { useCatalog, type MenuField } from './use-catalog-menu';

interface DrawnPill {
  key: number;
  host: HTMLElement;
  entry: CatalogEntry;
}

const NO_PILLS: DrawnPill[] = [];

/** The pill hosts live in DOM that React does not render, so what to draw into them reaches React as an external store. */
function createPillStore() {
  let pills = NO_PILLS;
  let nextKey = 0;
  const keys = new WeakMap<HTMLElement, number>();
  const listeners = new Set<() => void>();
  const keyOf = (host: HTMLElement) => keys.get(host) ?? keys.set(host, nextKey++).get(host) ?? 0;
  const drawnAs = (pill: DrawnPill, { host, entry }: Omit<DrawnPill, 'key'>) =>
    pill.host === host &&
    pill.entry.token === entry.token &&
    pill.entry.title === entry.title &&
    pill.entry.kind === entry.kind &&
    pill.entry.mediaType === entry.mediaType;
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read: () => pills,
    draw: (next: Array<Omit<DrawnPill, 'key'>>) => {
      if (next.length === pills.length && next.every((pill, index) => drawnAs(pills[index], pill))) return;
      pills = next.map((pill) => ({ ...pill, key: keyOf(pill.host) }));
      for (const listener of listeners) listener();
    },
  };
}

/** Returns whether the field was rebuilt, which drops the selection. `caret` is where typing is going on, null when nowhere. */
function show({
  root,
  text,
  catalog,
  caret,
  pills,
  store,
}: {
  root: HTMLElement;
  text: string;
  catalog: ChatCatalog;
  caret: number | null;
  pills: DraftPill[];
  store: ReturnType<typeof createPillStore>;
}): boolean {
  const parts = segmentDraft({ text, catalog, caret, pills });
  const rebuilt = showDraft({ root, parts });
  const entries = parts.flatMap((part) => (part.entry ? [part.entry] : []));
  store.draw(pillHosts(root).map((host, index) => ({ host, entry: entries[index] })));
  return rebuilt;
}

function revealCaret({ root, atEnd }: { root: HTMLElement; atEnd: boolean }) {
  if (atEnd) {
    root.scrollTop = root.scrollHeight;
    return;
  }
  const selection = root.ownerDocument.getSelection();
  const caret = selection?.rangeCount ? selection.getRangeAt(0).getClientRects?.()[0] : undefined;
  if (!caret) return;
  const box = root.getBoundingClientRect();
  if (caret.bottom > box.bottom) root.scrollTop += caret.bottom - box.bottom;
  else if (caret.top < box.top) root.scrollTop -= box.top - caret.top;
}

function dropOffset({ root, event }: { root: HTMLElement; event: DragEvent }): number | null {
  const range = root.ownerDocument.caretRangeFromPoint?.(event.clientX, event.clientY);
  return range && root.contains(range.startContainer) ? offsetOf({ root, node: range.startContainer, offset: range.startOffset }) : null;
}

interface Snapshot {
  text: string;
  caret: number;
}

/**
 * What React knows of the field's content: nothing, and it leaves it alone. Without it, text typed into the server's page before
 * React takes over is a hydration mismatch: React would build the field again, empty.
 */
const NOT_REACTS = { __html: '' };

/** Text typed before the page was ready goes after the text the field starts with (an Ask Madison), as if typed there. */
export const typedAfter = (start: string, typed: string) => (start && typed && !/\s$/.test(start) ? `${start} ${typed}` : start + typed);

/**
 * A field that had the focus before this code ran: the event is played again, for `onFocus` and for React's own `onSelect`,
 * which follows only a field whose focus it saw. A blur and a focus would do more: the blur draws the old value.
 */
const replayFocus = (root: HTMLElement) => root.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));

const TYPING_PAUSE_MS = 600;
const HISTORY_STEPS = 100;

export interface TokenFieldProps extends Pick<
  AriaAttributes,
  'aria-label' | 'aria-invalid' | 'aria-describedby' | 'aria-autocomplete' | 'aria-haspopup' | 'aria-controls' | 'aria-activedescendant'
> {
  ref?: Ref<MenuField>;
  value: string;
  onValueChange: (value: string) => void;
  /** After every change of the text or of the selection made in the field. `afterPill`: the caret stands right after a pill, so the token before it is not being typed. */
  onCaretChange?: (draft: { text: string; caret: number; afterPill: boolean }) => void;
  /** Runs before the field's own handling; preventing the default there stops the field from acting on the key. Enter is a new line unless it does. */
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  /** Files on the clipboard go here, unless they come with a text of their own: then only that text is pasted. */
  onPasteFiles?: (files: File[]) => void;
  /** A `<label for>` with this id names the field and focuses it on a click, as it would a textarea. */
  id?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
}

/**
 * Whether the text of a paste says no more than its files: none, or their names or paths, as a file manager copies files. Cells copied in a
 * sheet come as their text and a picture of it: there the text is what the person means.
 */
function namesOnly({ text, files }: { text: string; files: File[] }): boolean {
  const names = new Set(files.map((file) => file.name));
  return text
    .split('\n')
    .map((line) => line.trim())
    .every((line) => line === '' || names.has(line) || names.has(line.split(/[\\/]/).at(-1)!));
}

/**
 * A multi-line text field whose value is a plain string, shown with every complete `/command` and `@reference` as one pill.
 * The browser edits the content and React never renders it: the field keeps it in step with `value` by hand, so nothing
 * else may write into the element. Text typed into the server's page, before this code ran, becomes the value (`onValueChange`).
 */
export function TokenField({
  ref,
  value,
  onValueChange,
  onCaretChange,
  onKeyDown,
  onFocus,
  onBlur,
  onPasteFiles,
  id,
  placeholder,
  disabled = false,
  className,
  style,
  ...aria
}: TokenFieldProps) {
  const catalog = useCatalog();
  const rootRef = useRef<HTMLDivElement>(null);
  const [store] = useState(createPillStore);
  const pills = useSyncExternalStore(store.subscribe, store.read, () => NO_PILLS);
  const composing = useRef(false);
  const lastCaret = useRef(0);
  const takenOver = useRef(false);
  const history = useRef<{ past: Snapshot[]; future: Snapshot[]; at: number }>({ past: [], future: [], at: 0 });

  useImperativeHandle(
    ref,
    () => ({
      focus: () => rootRef.current?.focus(),
      setCaret: (offset) => {
        const root = rootRef.current;
        if (!root) return;
        const caret = Math.min(offset, readDraft(root).text.length);
        writeCaret({ root, offset: caret });
        lastCaret.current = caret;
      },
      contains: (node) => rootRef.current?.contains(node) ?? false,
    }),
    [],
  );

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || composing.current) return;
    const shown = readDraft(root);
    const focused = root.ownerDocument.activeElement === root;
    const first = !takenOver.current;
    takenOver.current = true;
    if (first && shown.text.trim() !== '') {
      const text = typedAfter(value, shown.text);
      const caret = text.length - shown.text.length + (readSelection(root)?.focus ?? shown.text.length);
      show({ root, text, catalog, caret: focused ? caret : null, pills: [], store });
      if (focused) writeCaret({ root, offset: caret });
      lastCaret.current = caret;
      onValueChange(text);
      if (focused) replayFocus(root);
      return;
    }
    const setFromOutside = shown.text !== value;
    const typingAt = focused && !setFromOutside ? (readSelection(root)?.focus ?? null) : null;
    const rebuilt = show({ root, text: value, catalog, caret: typingAt, pills: setFromOutside ? [] : shown.pills, store });
    if (rebuilt && focused) writeCaret({ root, offset: typingAt ?? value.length });
    if (first && focused) replayFocus(root);
    if (!setFromOutside) return;
    history.current =
      value === ''
        ? { past: [], future: [], at: 0 }
        : { past: [...history.current.past, { text: shown.text, caret: lastCaret.current }], future: [], at: 0 };
  }, [value, catalog, store]);

  useEffect(() => {
    const root = rootRef.current;
    const label = id && root ? [...root.ownerDocument.querySelectorAll('label')].find((one) => one.htmlFor === id) : undefined;
    if (!root || !label) return;
    label.id ||= `${id}-label`;
    root.setAttribute('aria-labelledby', label.id);
    const focus = () => root.focus();
    label.addEventListener('click', focus);
    return () => label.removeEventListener('click', focus);
  }, [id]);

  const tellCaret = (root: HTMLElement) => {
    const selection = readSelection(root);
    if (!selection) return;
    const shown = readDraft(root);
    lastCaret.current = selection.focus;
    onCaretChange?.({
      text: shown.text,
      caret: selection.focus,
      afterPill: shown.pills.some((pill) => pill.start + pill.token.length === selection.focus),
    });
  };

  const remember = () => {
    const steps = history.current;
    const now = Date.now();
    if (now - steps.at > TYPING_PAUSE_MS) steps.past = [...steps.past.slice(1 - HISTORY_STEPS), { text: value, caret: lastCaret.current }];
    steps.at = now;
    steps.future = [];
  };

  /** A change the field makes itself, where the browser would not make it the way the value needs. */
  const put = ({ text, caret, typingAt, kept }: { text: string; caret: number; typingAt: number | null; kept: DraftPill[] }) => {
    const root = rootRef.current;
    if (!root) return;
    show({ root, text, catalog, caret: typingAt, pills: kept, store });
    writeCaret({ root, offset: caret });
    revealCaret({ root, atEnd: caret === text.length });
    if (text !== value) onValueChange(text);
    lastCaret.current = caret;
    tellCaret(root);
  };

  /** `complete` makes every token in the result a pill, also one the caret ends right after. */
  const replace = ({ start, end, insert, complete = false }: { start: number; end: number; insert: string; complete?: boolean }) => {
    const root = rootRef.current;
    if (!root) return;
    const shown = readDraft(root);
    const shift = insert.length - (end - start);
    const kept = shown.pills.flatMap((pill) => {
      if (pill.start + pill.token.length <= start) return [pill];
      return pill.start >= end ? [{ ...pill, start: pill.start + shift }] : [];
    });
    const caret = start + insert.length;
    remember();
    put({ text: `${shown.text.slice(0, start)}${insert}${shown.text.slice(end)}`, caret, typingAt: complete ? null : caret, kept });
  };

  const stepThrough = (from: 'past' | 'future') => {
    const steps = history.current;
    const snapshot = steps[from].at(-1);
    if (!snapshot) return;
    steps[from] = steps[from].slice(0, -1);
    const to = from === 'past' ? 'future' : 'past';
    steps[to] = [...steps[to], { text: value, caret: lastCaret.current }];
    steps.at = 0;
    put({ ...snapshot, typingAt: null, kept: [] });
  };

  const followBrowser = () => {
    const root = rootRef.current;
    if (!root) return;
    const shown = readDraft(root);
    const selection = readSelection(root);
    if (!composing.current) {
      const rebuilt = show({ root, text: shown.text, catalog, caret: selection?.focus ?? null, pills: shown.pills, store });
      if (rebuilt && selection) writeCaret({ root, offset: selection.focus });
    }
    if (shown.text !== value) {
      remember();
      onValueChange(shown.text);
    }
    tellCaret(root);
  };

  const followSelection = () => {
    const root = rootRef.current;
    if (!root) return;
    settleCaret(root);
    tellCaret(root);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    const root = rootRef.current;
    const selection = root ? readSelection(root) : null;
    if (event.defaultPrevented || disabled || !root || !selection || composing.current || event.nativeEvent.isComposing) return;
    const shown = readDraft(root);
    const collapsed = selection.start === selection.end;
    const withCommand = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (withCommand && !event.altKey && (key === 'z' || key === 'y')) {
      event.preventDefault();
      stepThrough(key === 'y' || event.shiftKey ? 'future' : 'past');
    } else if (event.key === 'Enter') {
      event.preventDefault();
      replace({ start: selection.start, end: selection.end, insert: '\n' });
    } else if (event.key === 'Backspace' || event.key === 'Delete') {
      const pill = shown.pills.find((one) => (event.key === 'Backspace' ? one.start + one.token.length : one.start) === selection.focus);
      // An empty field keeps its filler line, which the browser would delete.
      if (shown.text === '') event.preventDefault();
      else if (!collapsed) {
        event.preventDefault();
        replace({ start: selection.start, end: selection.end, insert: '' });
      } else if (pill && !withCommand && !event.altKey) {
        event.preventDefault();
        replace({ start: pill.start, end: pill.start + pill.token.length, insert: '' });
      }
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && collapsed && !withCommand && !event.altKey && !event.shiftKey) {
      const pill = shown.pills.find((one) => (event.key === 'ArrowLeft' ? one.start + one.token.length : one.start) === selection.focus);
      if (!pill) return;
      event.preventDefault();
      writeCaret({ root, offset: event.key === 'ArrowLeft' ? pill.start : pill.start + pill.token.length });
      followSelection();
    }
  };

  const copy = (event: ClipboardEvent<HTMLDivElement>): { start: number; end: number } | null => {
    const root = rootRef.current;
    const selection = root ? readSelection(root) : null;
    if (!root || !selection || selection.start === selection.end) return null;
    event.preventDefault();
    event.clipboardData.setData('text/plain', readDraft(root).text.slice(selection.start, selection.end));
    return selection;
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (disabled) return;
    const files = [...event.clipboardData.items]
      .flatMap((item) => (item.kind === 'file' ? [item.getAsFile()] : []))
      .filter((file) => file !== null);
    const text = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
    if (files.length > 0 && namesOnly({ text, files })) {
      onPasteFiles?.(files);
      return;
    }
    const root = rootRef.current;
    const selection = root ? readSelection(root) : null;
    if (selection && text) replace({ start: selection.start, end: selection.end, insert: text, complete: true });
  };

  /** Dropped files are left to whoever takes them around the field; dropped text goes in as plain text, where the browser would bring its markup. */
  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    const root = rootRef.current;
    if (!root || event.dataTransfer.files.length > 0) return;
    event.preventDefault();
    if (disabled) return;
    const at = dropOffset({ root, event }) ?? readSelection(root)?.focus ?? readDraft(root).text.length;
    const text = event.dataTransfer.getData('text/plain').replace(/\r\n?/g, '\n');
    if (!text) return;
    root.focus();
    replace({ start: at, end: at, insert: text, complete: true });
  };

  return (
    <>
      <div
        {...aria}
        ref={rootRef}
        id={id}
        role="textbox"
        aria-multiline
        aria-placeholder={placeholder}
        aria-disabled={disabled || undefined}
        contentEditable={!disabled}
        tabIndex={disabled ? undefined : 0}
        onInput={followBrowser}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
          followBrowser();
        }}
        onKeyDown={handleKeyDown}
        onSelect={followSelection}
        onFocus={() => {
          onFocus?.();
          followSelection();
        }}
        onBlur={() => {
          const root = rootRef.current;
          if (root && !composing.current) show({ root, text: value, catalog, caret: null, pills: readDraft(root).pills, store });
          onBlur?.();
        }}
        onCopy={copy}
        onCut={(event) => {
          const cut = copy(event);
          if (cut && !disabled) replace({ ...cut, insert: '' });
        }}
        onPaste={handlePaste}
        onDragStart={(event) => event.preventDefault()}
        onDrop={handleDrop}
        style={style}
        dangerouslySetInnerHTML={NOT_REACTS}
        suppressHydrationWarning
        className={cn(
          'whitespace-pre-wrap break-words text-sm text-foreground focus-visible:outline-hidden',
          value === '' &&
            // Not beside text typed before the page is ready: `value` does not have it yet.
            'before:pointer-events-none before:float-left before:h-0 before:text-muted-foreground before:content-[attr(aria-placeholder)] [&:not(:empty):not(:has(>br:only-child))]:before:content-none',
          disabled && 'cursor-not-allowed opacity-50',
          className,
        )}
      />
      {pills.map((pill) => createPortal(<CatalogChip entry={pill.entry} />, pill.host, String(pill.key)))}
    </>
  );
}
