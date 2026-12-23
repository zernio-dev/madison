'use client';

import { createContext, type ReactNode, useContext, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';

/** The place of the main button in the row of buttons of a step (StoryStep). */
type StoryActionPlace = {
  slot: HTMLElement | null;
  /** The content of the step has the main button now, so the step shows no Continue. Gives the way to take that back. */
  take: () => () => void;
  /** Only on the step that waits for the model's key: its save is the main button, and the set-up goes on by itself after it. */
  onKeySaved?: () => void;
};

export const StoryActionContext = createContext<StoryActionPlace | null>(null);

/** What the set-up does once a key is saved, or undefined where the key's own Save stays beside its field (Settings, a chat). */
export const useKeySaved = () => useContext(StoryActionContext)?.onKeySaved;

/**
 * The main button of a step that belongs to its content, such as the submit of a form (`form` names it: the button is not inside it). It
 * shows in the step's row of buttons, in the place of Continue; outside of a step, where it stands.
 */
export function StoryAction({ children }: { children: ReactNode }) {
  const place = useContext(StoryActionContext);
  const take = place?.take;
  useLayoutEffect(() => take?.(), [take]);
  if (!place) return children;
  return place.slot ? createPortal(children, place.slot) : null;
}
