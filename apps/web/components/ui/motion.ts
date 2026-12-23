// Each popup also sets its own `origin-(--radix-<part>-content-transform-origin)`: Tailwind only finds literal class names.
const popupEnter =
  "animate-in fade-in-0 zoom-in-95 duration-enter ease-enter data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2"

export const popupMotion = `${popupEnter} data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:duration-exit data-[state=closed]:ease-exit`

// A menu or select list blocks every click outside it until it unmounts, and an exit animation keeps it mounted: the
// click right after Escape or a pick was lost. They therefore open like every popup and close at once.
export const menuMotion = popupEnter

export const overlayMotion =
  "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:duration-enter data-[state=open]:ease-enter data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-exit data-[state=closed]:ease-exit"

// A closing panel takes no taps: one landing during the exit animation would act on the panel it is leaving.
export const panelMotion =
  "data-[state=closed]:pointer-events-none data-[state=open]:animate-in data-[state=open]:duration-enter data-[state=open]:ease-enter data-[state=closed]:animate-out data-[state=closed]:duration-exit data-[state=closed]:ease-exit"

// For what folds in place inside a `group` carrying `data-state="expanded" | "collapsed"` (the desktop sidebar): unfolding
// enters, folding exits. Under the new look only, while today's look keeps its linear 200ms.
export const foldMotion =
  "look-v2:group-data-[state=expanded]:duration-enter look-v2:group-data-[state=expanded]:ease-enter look-v2:group-data-[state=collapsed]:duration-exit look-v2:group-data-[state=collapsed]:ease-exit look-v2:motion-reduce:transition-none"

// Inside the desktop sidebar: what the folded rail has no room for fades out in place instead of leaving the layout, so
// nothing beside it reflows while the width animates.
export const fadeWhenFolded = `look-v2:transition-opacity look-v2:group-data-[collapsible=icon]:pointer-events-none look-v2:group-data-[collapsible=icon]:opacity-0 ${foldMotion}`

// What folds in place through Radix Collapsible: it grows to and shrinks from the height Radix measures, so what sits
// below slides instead of jumping. `overflow-hidden` is what lets the height clip the content mid-fold.
export const collapseMotion =
  "overflow-hidden data-[state=open]:animate-collapsible-down data-[state=open]:duration-enter data-[state=open]:ease-enter data-[state=closed]:animate-collapsible-up data-[state=closed]:duration-exit data-[state=closed]:ease-exit motion-reduce:animate-none"

// A section mounted only while it is open (`open ? … : null`): it fades and drops in from its toggle; closing unmounts at once.
export const revealMotion = "animate-in fade-in-0 slide-in-from-top-1 duration-enter ease-enter motion-reduce:animate-none"
