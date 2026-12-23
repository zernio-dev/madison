import type { MouseEvent } from 'react';

const opensElsewhere = (event: MouseEvent) => event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0;

/**
 * For an action with both `href` and `onClick`: once the page is interactive the click runs `onClick` and stays put; a
 * click before hydration has no handler yet and follows the link, so it is never lost. A modified click (new tab or
 * window) still follows the link.
 */
export const runInsteadOfLink = (onClick: (() => void) | undefined) =>
  onClick && ((event: MouseEvent) => {
    if (opensElsewhere(event)) return;
    event.preventDefault();
    onClick();
  });
