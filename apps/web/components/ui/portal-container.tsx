"use client";

import { createContext, useContext, useSyncExternalStore, type ReactNode, type Ref } from "react";
import { useComposedRefs } from "radix-ui/internal";

/** Where overlays (dialog, sheet, popover, menu, tooltip, select) portal to; unset, they portal to <body>. */
export const PortalContainer = createContext<HTMLElement | null>(null);

export function usePortalContainer(): HTMLElement | undefined {
  return useContext(PortalContainer) ?? undefined;
}

const scopeRoots = new Map<string, HTMLElement>();

// Created on first use and kept (empty while closed), so every overlay of a scope always finds the same element.
function scopeRoot(attribute: string): HTMLElement {
  const existing = scopeRoots.get(attribute);
  if (existing) return existing;
  const element = document.createElement("div");
  element.setAttribute(attribute, "");
  document.body.appendChild(element);
  scopeRoots.set(attribute, element);
  return element;
}

const subscribeToNothing = () => () => {};

/**
 * Portals every overlay opened inside it (the sheet itself, its menus, selects, popovers, tooltips) into one element
 * on <body> carrying `attribute`, so CSS scoped to that attribute reaches them while they keep body-level stacking.
 * Renders nothing on the server, so nothing mounts on <body> first and then moves.
 */
export function PortalScope({ attribute, children }: { attribute: `data-${string}`; children: ReactNode }) {
  const root = useSyncExternalStore(subscribeToNothing, () => scopeRoot(attribute), () => null);
  if (!root) return null;
  return <PortalContainer.Provider value={root}>{children}</PortalContainer.Provider>;
}

const HIDDEN_WITH_OWNER = "hiddenWithOwner";

// React hides an <Activity>'s DOM but leaves what it portaled painted, so an overlay left open on a route
// Next preserves floats over the next page. Activity detaches refs when it hides and reattaches them on reveal.
function hideWithOwner(node: HTMLElement | null) {
  if (!node) return;
  if (node.dataset[HIDDEN_WITH_OWNER] !== undefined) {
    delete node.dataset[HIDDEN_WITH_OWNER];
    node.style.removeProperty("display");
  }
  return () => {
    node.dataset[HIDDEN_WITH_OWNER] = "";
    node.style.setProperty("display", "none", "important");
  };
}

/** The ref for an overlay's portaled element (content, overlay): hides it while the route that rendered it is hidden. */
export function usePortaledRef<T extends HTMLElement>(ref: Ref<T>) {
  return useComposedRefs(ref, hideWithOwner);
}
