"use client";

import { forwardRef, type ComponentProps } from "react";
import { Search, X } from "@/components/ui/icons";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { cn } from "@/libs/design-system";

export interface SearchChip {
  label: string;
  onRemove: () => void;
  /** An excluded value, drawn in the danger tone. */
  exclude?: boolean;
}

type SearchInputProps = Omit<ComponentProps<"input">, "value" | "onChange" | "type"> & {
  value: string;
  onChange: (value: string) => void;
  /** The active filters, shown as removable chips inside the box before the text. */
  chips?: SearchChip[];
};

const SEARCH_ICON = "pointer-events-none size-3.5 shrink-0 text-muted-foreground/70 look-v2:size-4 look-v2:text-muted-foreground";
// text-base on phones stops iOS Safari zooming into the field on focus.
const INPUT_TEXT = "text-base sm:text-sm";

/**
 * THE search box of the dashboard: list toolbars, pickers and drawers. Controlled and immediate;
 * debounce the value where it feeds a fetch (`useDebouncedValue`). The clear button shows once
 * there is text.
 */
export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(
  ({ value, onChange, placeholder = "Search", chips, className, ...props }, ref) => {
    if (chips?.length) {
      return (
        <div
          className={cn(
            "h-9",
            "flex w-full min-w-0 items-center gap-1.5 overflow-x-auto rounded-md border border-input bg-card px-3 [scrollbar-width:none] focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-1 focus-within:ring-offset-background",
            "look-v2:h-(--size-control-md) look-v2:px-2 look-v2:focus-within:border-ring look-v2:focus-within:ring-0 look-v2:focus-within:ring-offset-0",
            className,
          )}
        >
          <Search aria-hidden="true" className={SEARCH_ICON} />
          {chips.map((chip) => (
            <Badge
              key={chip.label}
              title={chip.label}
              variant={chip.exclude ? "destructive" : "neutral"}
              onRemove={chip.onRemove}
              removeLabel={`Remove ${chip.label}`}
              className="max-w-60 shrink-0 font-normal"
            >
              <span className="truncate">{chip.label}</span>
            </Badge>
          ))}
          <input
            ref={ref}
            type="search"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            placeholder={placeholder}
            aria-label={props["aria-label"] ?? placeholder}
            className={cn("min-w-16 flex-1 text-ellipsis bg-transparent text-foreground outline-hidden placeholder:text-muted-foreground look-v2:placeholder:text-[hsl(var(--text-placeholder))] [&::-webkit-search-cancel-button]:hidden", INPUT_TEXT)}
            {...props}
          />
          {value && <ClearButton onClear={() => onChange("")} className="shrink-0" />}
        </div>
      );
    }
    return (
      <div className={cn("relative w-full", className)}>
        <Search aria-hidden="true" className={cn(SEARCH_ICON, "absolute left-2.5 top-1/2 -translate-y-1/2 look-v2:left-2")} />
        <Input
          ref={ref}
          type="search"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          aria-label={props["aria-label"] ?? placeholder}
          // A placeholder longer than a narrow field ends in an ellipsis instead of a letter cut in half.
          className={cn("text-ellipsis pl-8 pr-8 look-v2:pl-8 look-v2:pr-8 [&::-webkit-search-cancel-button]:hidden", INPUT_TEXT)}
          {...props}
        />
        {value && <ClearButton onClear={() => onChange("")} className="absolute right-1.5 top-1/2 -translate-y-1/2" />}
      </div>
    );
  },
);
SearchInput.displayName = "SearchInput";

function ClearButton({ onClear, className }: { onClear: () => void; className?: string }) {
  return (
    <button
      type="button"
      aria-label="Clear search"
      onClick={onClear}
      className={cn("flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground", className)}
    >
      <X className="size-4" />
    </button>
  );
}
