'use client';

import { useEffect, useRef, useState } from 'react';
import { useResizableWidth } from '@/components/ui/resize-handle';
import { useMediaQuery } from '@/hooks/use-media-query';

const CONVERSATIONS = { storageKey: 'madison.chat.conversations-width', defaultWidth: 256, minWidth: 208 };
const CONVERSATIONS_MAX = 480;
const STAGED = { storageKey: 'madison.chat.staged-width', defaultWidth: 384, minWidth: 320 };
const STAGED_MAX = 800;
/** Narrower than the thread is at 1280px beside the sidebar with both panels at their defaults (about 360px), so those defaults still fit where the staged changes first show. */
const CHAT_MIN_WIDTH = 320;
/** Tailwind's `xl`, which the staged changes aside shows itself from (`xl:flex`). */
const STAGED_SHOWN = '(min-width: 80rem)';

/**
 * The widths of the two panels beside the thread. They share what the chat's box has left once the thread keeps its readable
 * minimum: conversations first, leaving the staged changes their minimum while they are shown, then staged changes with the rest.
 * `layoutRef` goes on the element that holds the three columns.
 */
export function usePanelWidths() {
  const layoutRef = useRef<HTMLDivElement>(null);
  // The menu that folds or opens gives the chat another width with no resize of the window: a new width draws the panels again.
  const [, setLayoutWidth] = useState(0);
  useEffect(() => {
    const layout = layoutRef.current;
    if (!layout) return;
    const observer = new ResizeObserver(() => setLayoutWidth(layout.clientWidth));
    observer.observe(layout);
    return () => observer.disconnect();
  }, []);
  const stagedShown = useMediaQuery(STAGED_SHOWN);
  const roomForPanels = () => (layoutRef.current?.clientWidth ?? Number.POSITIVE_INFINITY) - CHAT_MIN_WIDTH;
  const conversations = useResizableWidth({
    ...CONVERSATIONS,
    maxWidth: () => Math.min(CONVERSATIONS_MAX, roomForPanels() - (stagedShown ? STAGED.minWidth : 0)),
  });
  const staged = useResizableWidth({ ...STAGED, maxWidth: () => Math.min(STAGED_MAX, roomForPanels() - conversations.width) });
  return { layoutRef, conversations, staged };
}
