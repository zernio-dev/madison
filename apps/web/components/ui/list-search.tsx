"use client";

import * as React from "react";
import { Search } from "@/components/ui/icons";
import { cn } from "@/libs/utils/cn";

const DIACRITICS = /\p{Diacritic}/gu;

function fold(text: string): string {
  return text.normalize("NFD").replace(DIACRITICS, "").toLowerCase();
}

/** Case- and accent-insensitive: "cote" finds "Côte d’Ivoire". */
export function matchesListSearch(text: string, query: string): boolean {
  const q = fold(query.trim());
  return !q || fold(text).includes(q);
}

/** The search row at the top of a dropdown list (FilterDropdown, Select). */
export const ListSearchInput = React.forwardRef<
  HTMLInputElement,
  { value: string; onValueChange: (value: string) => void; placeholder: string; className?: string } & Omit<
    React.InputHTMLAttributes<HTMLInputElement>,
    "value" | "onChange" | "placeholder" | "className"
  >
>(({ value, onValueChange, placeholder, className, ...props }, ref) => (
  <div className={cn("mb-1 flex items-center gap-2 border-b border-border px-2 py-2 text-muted-foreground", className)}>
    <Search className="size-4 shrink-0" aria-hidden="true" />
    <input
      ref={ref}
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
      placeholder={placeholder}
      aria-label={placeholder}
      autoComplete="off"
      // text-base on mobile prevents iOS Safari's auto-zoom (it zooms any
      // input whose computed font-size is < 16px on focus).
      className="w-full min-w-0 bg-transparent text-base text-foreground placeholder:text-muted-foreground/60 focus:outline-hidden sm:text-sm"
      {...props}
    />
  </div>
));
ListSearchInput.displayName = "ListSearchInput";
