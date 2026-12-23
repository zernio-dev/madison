"use client";

import { useEffect, useEffectEvent, useLayoutEffect } from "react";
import { EARLY_CLICK_ATTR, EARLY_CLICK_EVENT, EARLY_CLICK_MAX_WAIT_MS, EARLY_CLICK_PENDING_ATTR } from "./early-click-script";

/**
 * Takes `id`'s queued clicks out of the queue (in place: the head script holds the same array), clears its buttons'
 * pending mark, and says whether a click recent enough to act on was there.
 */
export function settleEarlyClick(id: string): boolean {
  if (typeof window === "undefined") return false;
  const queue = window.__earlyClicks;
  let recent = false;
  if (queue) {
    for (let i = queue.length - 1; i >= 0; i--) {
      if (queue[i].id !== id) continue;
      if (Date.now() - queue[i].at <= EARLY_CLICK_MAX_WAIT_MS) recent = true;
      queue.splice(i, 1);
    }
  }
  document.querySelectorAll(`[${EARLY_CLICK_ATTR}="${id}"][${EARLY_CLICK_PENDING_ATTR}]`).forEach((element) => {
    element.removeAttribute(EARLY_CLICK_PENDING_ATTR);
    element.removeAttribute("aria-busy");
  });
  return recent;
}

const hasRecentClick = (id: string) =>
  (window.__earlyClicks ?? []).some((click) => click.id === id && Date.now() - click.at <= EARLY_CLICK_MAX_WAIT_MS);

/**
 * Keeps the spinner on a button drawn after the click was queued: the page can swap the server-drawn button for a new
 * one right after hydration (measured on the Connections page), and the new one would otherwise look idle while the
 * click still waits.
 */
export function useEarlyClickPendingMark(id: string | undefined) {
  useLayoutEffect(() => {
    if (!id || !hasRecentClick(id)) return;
    document.querySelectorAll(`[${EARLY_CLICK_ATTR}="${id}"]`).forEach((element) => {
      element.setAttribute(EARLY_CLICK_PENDING_ATTR, "");
      element.setAttribute("aria-busy", "true");
    });
  }, [id]);
}

/**
 * Runs `run` once, when `ready`, if the `id` button was clicked before hydration. `run` undefined once ready (the page
 * cannot offer the action after all) drops the click. A page that never gets ready drops it after EARLY_CLICK_MAX_WAIT_MS,
 * so the spinner never sticks. A click on the hydrated button settles the queue too (HeaderButton), so it never runs twice.
 */
export function useEarlyClick(id: string, run: (() => void) | undefined, ready: boolean) {
  const onClick = useEffectEvent(() => run?.());
  const canRun = !!run;
  // Committed: from here React takes the button's clicks, so the head script stops queueing them.
  useEffect(() => {
    const live = (window.__earlyClickLive ??= {});
    live[id] = true;
    const pagePath = window.location.pathname;
    return () => {
      delete live[id];
      // Leaving the page drops a click still waiting, so coming back does not open the drawer unasked. Only leaving it:
      // the page can remount in place right after hydration, and that click must still run. The new path is in the
      // address bar once the navigation that unmounted us has committed.
      setTimeout(() => {
        if (window.location.pathname !== pagePath) settleEarlyClick(id);
      }, 0);
    };
  }, [id]);
  useEffect(() => {
    if (!ready) {
      const giveUp = setTimeout(() => settleEarlyClick(id), EARLY_CLICK_MAX_WAIT_MS);
      return () => clearTimeout(giveUp);
    }
    if (settleEarlyClick(id) && canRun) onClick();
    // A press that began before the commit and ended after it. Deferred past the click event the same press may still
    // fire on the live button: that click settles the queue itself (HeaderButton), so the action runs once.
    let later: ReturnType<typeof setTimeout> | undefined;
    const onLatePress = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id) return;
      clearTimeout(later);
      later = setTimeout(() => {
        if (settleEarlyClick(id) && canRun) onClick();
      }, 0);
    };
    window.addEventListener(EARLY_CLICK_EVENT, onLatePress);
    return () => {
      clearTimeout(later);
      window.removeEventListener(EARLY_CLICK_EVENT, onLatePress);
    };
  }, [id, ready, canRun]);
}
