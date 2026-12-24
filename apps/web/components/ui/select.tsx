"use client"

import * as React from "react"
import { Select as SelectPrimitive } from "radix-ui"
import { Check, ChevronDown, ChevronUp } from "@/components/ui/icons"
import { OptionWithDescription } from "./option-with-description"

import { cn } from "@/libs/utils/cn"
import { usePortalContainer, usePortaledRef } from "./portal-container"
import { menuMotion } from "./motion"
import { ListSearchInput, matchesListSearch } from "./list-search"
import { dropStrayClicksOfOutsideTap } from "./drop-stray-clicks-of-outside-tap"

/** A list longer than this opens with a search row on top. */
const SEARCH_FROM_OPTIONS = 8

interface SelectSearch {
  query: string
  register: (id: string, text: string) => () => void
}

const SelectSearchContext = React.createContext<SelectSearch | null>(null)

function useSelectSearch() {
  const [query, setQuery] = React.useState("")
  const [texts, setTexts] = React.useState<ReadonlyMap<string, string>>(new Map())
  const register = React.useCallback((id: string, text: string) => {
    setTexts((prev) => new Map(prev).set(id, text))
    return () =>
      setTexts((prev) => {
        const next = new Map(prev)
        next.delete(id)
        return next
      })
  }, [])
  const searchable = texts.size > SEARCH_FROM_OPTIONS
  const activeQuery = searchable ? query : ""
  const matchCount = React.useMemo(() => [...texts.values()].filter((text) => matchesListSearch(text, activeQuery)).length, [texts, activeQuery])
  const context = React.useMemo(() => ({ query: activeQuery, register }), [activeQuery, register])
  return { context, searchable, query, setQuery, matchCount }
}

// Radix moves focus to the selected option (or to the list itself) once the
// list is placed; the search row takes it instead, until the user points at
// or steps through the options. Typing while an option has focus goes back to
// the search. Native listeners on the list element, because Radix focuses
// that element, which sits above anything this component renders; attached
// on mount, before Radix's own focus, and before the list knows its length.
function useSearchFocus(searchable: boolean) {
  const inputRef = React.useRef<HTMLInputElement>(null)
  const viewportRef = React.useRef<HTMLDivElement>(null)
  const initialFocusRef = React.useRef(true)
  React.useLayoutEffect(() => {
    const content = viewportRef.current?.closest<HTMLElement>("[data-slot=select-content]")
    if (!content) return
    const onFocusIn = (event: FocusEvent) => {
      const input = inputRef.current
      if (!input || !initialFocusRef.current || event.target === input) return
      initialFocusRef.current = false
      input.focus({ preventScroll: true })
    }
    const onPointerMove = () => {
      initialFocusRef.current = false
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const input = inputRef.current
      if (!input) return
      initialFocusRef.current = false
      const printable = event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey
      if (event.target === input || !printable) return
      event.stopPropagation()
      input.focus({ preventScroll: true })
    }
    content.addEventListener("focusin", onFocusIn, true)
    content.addEventListener("pointermove", onPointerMove, true)
    content.addEventListener("keydown", onKeyDown, true)
    return () => {
      content.removeEventListener("focusin", onFocusIn, true)
      content.removeEventListener("pointermove", onPointerMove, true)
      content.removeEventListener("keydown", onKeyDown, true)
    }
  }, [])
  React.useLayoutEffect(() => {
    if (searchable && initialFocusRef.current) inputRef.current?.focus({ preventScroll: true })
  }, [searchable])
  return { inputRef, viewportRef }
}

// Arrows reach Radix, which steps into the options (hidden ones cannot take
// focus, so they are skipped); every other key stays in the field so Radix's
// typeahead does not steal it. Enter picks the first match.
function onSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
  if (["ArrowDown", "ArrowUp", "Home", "End", "Escape", "Tab"].includes(event.key)) return
  event.stopPropagation()
  if (event.key !== "Enter" || event.nativeEvent.isComposing) return
  event.preventDefault()
  const content = event.currentTarget.closest("[data-slot=select-content]")
  const first = content?.querySelector<HTMLElement>("[role=option]:not([data-search-hidden]):not([data-disabled])")
  if (!first) return
  first.focus()
  first.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
}

// Radix closes an open list on every window resize (radix-ui/primitives#2634).
// On Android the soft keyboard resizes the window, so focusing the search row
// (or any field while the list is open) shut the list a frame after it opened.
// Closes that arrive during a resize dispatch are ignored; the popper
// repositions itself instead.
function closedByWindowResize() {
  return typeof window !== "undefined" && window.event?.type === "resize"
}

function Select({ open: openProp, defaultOpen = false, onOpenChange, ...props }: React.ComponentPropsWithoutRef<typeof SelectPrimitive.Root>) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen)
  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      if (!next && closedByWindowResize()) return
      if (openProp === undefined) setUncontrolledOpen(next)
      onOpenChange?.(next)
    },
    [openProp, onOpenChange]
  )
  return <SelectPrimitive.Root {...props} open={openProp ?? uncontrolledOpen} onOpenChange={handleOpenChange} />
}

const SelectGroup = SelectPrimitive.Group

const SelectValue = SelectPrimitive.Value

const SelectTrigger = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Trigger>
>(({ className, children, ...props }, ref) => (
  <SelectPrimitive.Trigger
    ref={ref}
    data-slot="select-trigger"
    className={cn(
      "look-v2:focus-visible:border-ring look-v2:focus-visible:ring-0 look-v2:focus-visible:ring-offset-0 look-v2:data-[state=open]:border-ring flex h-9 w-full items-center justify-between whitespace-nowrap rounded-md border border-input bg-card px-3 py-2 text-sm text-foreground data-placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50 [&>span]:line-clamp-1 look-v2:h-(--size-control-md) look-v2:gap-1.5 look-v2:px-2 look-v2:py-0 look-v2:hover:bg-accent look-v2:data-[state=open]:border-ring look-v2:disabled:opacity-100 look-v2:disabled:bg-muted look-v2:disabled:border-[hsl(var(--border-subtle))] look-v2:disabled:text-[hsl(var(--text-disabled))] look-v2:aria-invalid:border-foreground look-v2:aria-invalid:inset-ring look-v2:aria-invalid:inset-ring-foreground",
      className
    )}
    {...props}
  >
    {children}
    <SelectPrimitive.Icon asChild>
      <ChevronDown className="size-4 opacity-50 look-v2:text-muted-foreground look-v2:opacity-100" />
    </SelectPrimitive.Icon>
  </SelectPrimitive.Trigger>
))
SelectTrigger.displayName = SelectPrimitive.Trigger.displayName

const SelectScrollUpButton = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.ScrollUpButton>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.ScrollUpButton>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.ScrollUpButton
    ref={ref}
    className={cn(
      "flex cursor-default items-center justify-center py-1",
      className
    )}
    {...props}
  >
    <ChevronUp className="h-4 w-4" />
  </SelectPrimitive.ScrollUpButton>
))
SelectScrollUpButton.displayName = SelectPrimitive.ScrollUpButton.displayName

const SelectScrollDownButton = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.ScrollDownButton>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.ScrollDownButton>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.ScrollDownButton
    ref={ref}
    className={cn(
      "flex cursor-default items-center justify-center py-1",
      className
    )}
    {...props}
  >
    <ChevronDown className="h-4 w-4" />
  </SelectPrimitive.ScrollDownButton>
))
SelectScrollDownButton.displayName =
  SelectPrimitive.ScrollDownButton.displayName

const SelectContent = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Content>
>(({ className, children, position = "popper", onPointerDownOutside, ...props }, ref) => (
  <SelectPrimitive.Portal container={usePortalContainer()}>
    <SelectPrimitive.Content
      ref={usePortaledRef(ref)}
      data-slot="select-content"
      onPointerDownOutside={dropStrayClicksOfOutsideTap(onPointerDownOutside)}
      className={cn(
        "look-v2:shadow-(--shadow-md) relative z-50 min-w-32 overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-md origin-(--radix-select-content-transform-origin)",
        menuMotion,
        // Capped by the room Radix measures on the side it opens: with a bare 24rem, a long list with no 24rem free on
        // either side (a phone, or a field halfway down a sheet) flipped above its trigger and ran off the top of the
        // screen, search row first.
        position === "popper"
          ? "max-h-[min(24rem,var(--radix-select-content-available-height))] data-[side=bottom]:translate-y-1 data-[side=left]:-translate-x-1 data-[side=right]:translate-x-1 data-[side=top]:-translate-y-1"
          : "max-h-96",
        className
      )}
      position={position}
      {...props}
    >
      <SearchableList position={position}>{children}</SearchableList>
    </SelectPrimitive.Content>
  </SelectPrimitive.Portal>
))
SelectContent.displayName = SelectPrimitive.Content.displayName

// Rendered inside Radix's Content, which remounts it on every open (Radix
// keeps closed options in a detached fragment), so the query starts empty.
function SearchableList({ position, children }: { position: React.ComponentPropsWithoutRef<typeof SelectPrimitive.Content>["position"]; children: React.ReactNode }) {
  const { context, searchable, query, setQuery, matchCount } = useSelectSearch()
  const { inputRef, viewportRef } = useSearchFocus(searchable)
  return (
    <SelectSearchContext.Provider value={context}>
      {searchable && (
          <ListSearchInput ref={inputRef} value={query} onValueChange={setQuery} placeholder="Search" className="mb-0 shrink-0" onKeyDown={onSearchKeyDown} />
        )}
        {/* Radix measures whether the list overflows when an arrow mounts: remounted per search, they follow the filtered list. */}
        <SelectScrollUpButton key={`up-${context.query}`} />
        <SelectPrimitive.Viewport
          ref={viewportRef}
          className={cn(
            "p-1",
            position === "popper" && "w-full min-w-(--radix-select-trigger-width)"
          )}
        >
          {children}
          {searchable && matchCount === 0 && <div className="px-2 py-1.5 text-sm text-muted-foreground">No results</div>}
        </SelectPrimitive.Viewport>
        <SelectScrollDownButton key={`down-${context.query}`} />
    </SelectSearchContext.Provider>
  )
}

const SelectLabel = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Label>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Label>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.Label
    ref={ref}
    className={cn("look-v2:px-1.5 look-v2:text-sm look-v2:font-medium look-v2:text-muted-foreground px-2 py-1.5 text-sm font-semibold", React.useContext(SelectSearchContext)?.query && "hidden", className)}
    {...props}
  />
))
SelectLabel.displayName = SelectPrimitive.Label.displayName

// Filtered-out options stay mounted and only hide: Radix draws the trigger's
// value from the selected option's text, which must not vanish while searching.
const SelectItem = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Item> & {
    /** More words the search finds this option by, never shown (what it does, other names for it). */
    keywords?: string
    /** A line under the option in the list; the trigger shows only the option itself. */
    description?: React.ReactNode
  }
>(({ className, children, textValue, disabled, keywords, description, ...props }, ref) => {
  const search = React.useContext(SelectSearchContext)
  const register = search?.register
  const id = React.useId()
  const nodeRef = React.useRef<HTMLDivElement | null>(null)
  const [renderedText, setRenderedText] = React.useState("")
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- re-reads the rendered label after every render (children can change it); setting the same string bails out, so it settles
  React.useLayoutEffect(() => {
    const label = nodeRef.current?.querySelector("[data-option-label]") ?? nodeRef.current
    if (textValue === undefined) setRenderedText(label?.textContent?.trim() ?? "")
  })
  const text = textValue ?? renderedText
  const searchText = keywords ? `${text} ${keywords}` : text
  React.useLayoutEffect(() => register?.(id, searchText), [register, id, searchText])
  const hidden = !!search?.query && !matchesListSearch(searchText, search.query)
  const setRefs = React.useCallback(
    (node: HTMLDivElement | null) => {
      nodeRef.current = node
      if (typeof ref === "function") ref(node)
      else if (ref) ref.current = node
    },
    [ref]
  )
  return (
    <SelectPrimitive.Item
      ref={setRefs}
      textValue={textValue}
      // Disabled while hidden, so Radix's arrow keys and typeahead pass over it.
      disabled={disabled || hidden}
      data-search-hidden={hidden || undefined}
      className={cn(
        "look-v2:min-h-(--size-control-md) look-v2:py-1 relative flex w-full cursor-default select-none items-center rounded-sm py-1.5 pl-2 pr-8 text-sm outline-hidden focus:bg-accent focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50",
        className,
        hidden && "hidden"
      )}
      {...props}
    >
      <span className={cn("absolute right-2 flex h-3.5 w-3.5 items-center justify-center", description && "top-2")}>
        <SelectPrimitive.ItemIndicator>
          <Check className="h-4 w-4" />
        </SelectPrimitive.ItemIndicator>
      </span>
      {description ? (
        <OptionWithDescription description={description}>
          <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
        </OptionWithDescription>
      ) : (
        <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      )}
    </SelectPrimitive.Item>
  )
})
SelectItem.displayName = SelectPrimitive.Item.displayName

const SelectSeparator = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.Separator
    ref={ref}
    className={cn("-mx-1 my-1 h-px bg-border", React.useContext(SelectSearchContext)?.query && "hidden", className)}
    {...props}
  />
))
SelectSeparator.displayName = SelectPrimitive.Separator.displayName

/** A Select over plain options, for a form field: an empty value shows the placeholder (Radix options cannot be empty). */
function SelectField({
  options,
  value,
  onValueChange,
  placeholder = "Select...",
  className,
  ...trigger
}: {
  options: ReadonlyArray<{ value: string; label: React.ReactNode }>
  value: string
  onValueChange: (value: string) => void
  placeholder?: string
  className?: string
} & Pick<React.ComponentPropsWithoutRef<typeof SelectPrimitive.Trigger>, "id" | "disabled" | "aria-label" | "aria-invalid">) {
  return (
    <Select value={value || undefined} onValueChange={onValueChange} disabled={trigger.disabled}>
      <SelectTrigger className={className} {...trigger}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export {
  Select,
  SelectField,
  SelectGroup,
  SelectValue,
  SelectTrigger,
  SelectContent,
  SelectLabel,
  SelectItem,
  SelectSeparator,
  SelectScrollUpButton,
  SelectScrollDownButton,
}
