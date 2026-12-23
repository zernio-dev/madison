"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { DetailSize } from "@/components/ui/detail-view-types";

export interface ListOverrides {
  density?: "default" | "compact";
  rowDividers?: boolean;
  zebra?: boolean;
  toolbar?: "above" | "inside";
  counts?: boolean;
  stickyHeader?: boolean;
  /** Lab only: repeat each table's rows this many times, to stress-test long tables. */
  repeatRows?: number;
}

export interface RecipeOverrides {
  list?: ListOverrides;
  detail?: { size?: DetailSize };
  settings?: { spacing?: "compact" | "default" | "comfortable" };
}

/**
 * Design knobs the UI Lab sets on the recipes it renders. Production never mounts the provider,
 * so every recipe reads an empty object and keeps its own defaults.
 */
const RecipeOverridesContext = createContext<RecipeOverrides>({});

export function RecipeOverridesProvider({ value, children }: { value: RecipeOverrides; children: ReactNode }) {
  return <RecipeOverridesContext.Provider value={value}>{children}</RecipeOverridesContext.Provider>;
}

export function useRecipeOverrides(): RecipeOverrides {
  return useContext(RecipeOverridesContext);
}

// Literal class strings so Tailwind generates them.
const NO_ROW_DIVIDERS = "[&_tbody>tr]:border-transparent";
const ZEBRA_ROWS = "[&_tbody>tr:nth-child(even)]:bg-muted/40";

/** Classes for the table's outer box that restyle its rows without touching the cells. */
export function dataTableOverrideClass(list: ListOverrides | undefined): string {
  if (!list) return "";
  return [list.rowDividers === false && NO_ROW_DIVIDERS, list.zebra && ZEBRA_ROWS].filter(Boolean).join(" ");
}

export const SETTINGS_SPACING: Record<NonNullable<NonNullable<RecipeOverrides["settings"]>["spacing"]>, string> = {
  compact: "space-y-4",
  default: "space-y-6",
  comfortable: "space-y-8",
};
