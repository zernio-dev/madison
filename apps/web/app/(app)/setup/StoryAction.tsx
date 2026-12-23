'use client';

import { createContext, type ReactNode, useContext, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';

/** The place of the main button in the row of buttons of a step (StoryStep). */
type StoryActionPlace = {
  slot: HTMLElement | null;
  /** The content of the step has the main button now, so the step shows no Continue. Gives the way to take that back. */
  take: () => () => void;
};

export const StoryActionContext = createContext<StoryActionPlace | null>(null);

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
