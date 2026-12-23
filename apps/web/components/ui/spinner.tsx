import type { CSSProperties } from "react"
import { cn } from "@/libs/utils/cn"

type SpinnerSize = "xs" | "sm" | "md" | "lg"

interface SpinnerProps {
  className?: string
  size?: SpinnerSize
}

const SIZE_CLASSES: Record<SpinnerSize, string> = {
  xs: "h-3 w-3",
  sm: "h-4 w-4",
  md: "h-6 w-6",
  lg: "h-8 w-8",
}

// Whole pixels per size, so every cell lands on the pixel grid: 3 cells and 2 gaps fill the box.
const PIXEL_GRID: Record<SpinnerSize, { cell: number; gap: number }> = {
  xs: { cell: 3, gap: 1 },
  sm: { cell: 4, gap: 2 },
  md: { cell: 6, gap: 3 },
  lg: { cell: 8, gap: 4 },
}

const RAIN_SIZE = 3

/** The "rain" loop lights one diagonal per frame, moving down-right: the cell at row r, column c lights on frame (r + c) % 3. */
function rainDelay(index: number): string {
  const frame = (Math.floor(index / RAIN_SIZE) + (index % RAIN_SIZE)) % RAIN_SIZE
  return `calc(var(--spinner-duration) * ${-((RAIN_SIZE - frame) % RAIN_SIZE) / RAIN_SIZE})`
}

const RAIN_CELLS = Array.from({ length: RAIN_SIZE * RAIN_SIZE }, (_, index) => rainDelay(index))

export function Spinner({ className, size = "sm" }: SpinnerProps) {
  const { cell, gap } = PIXEL_GRID[size]
  return (
    <span className={cn("inline-flex shrink-0 items-center justify-center text-current", SIZE_CLASSES[size], className)}>
      {/* Two looks: both spinners render and the look shows one. */}
      <svg className="size-full animate-spin look-v2:hidden" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
        <path
          className="opacity-75"
          fill="currentColor"
          d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
        />
      </svg>
      <span data-pixel-spinner="" className="hidden look-v2:inline-grid" style={{ "--spinner-cell": `${cell}px`, "--spinner-gap": `${gap}px` } as CSSProperties}>
        {/* oxlint-disable-next-line react/no-array-index-key -- static list, never reorders or filters */}
        {RAIN_CELLS.map((delay, index) => <span key={index} style={{ animationDelay: delay }} />)}
      </span>
    </span>
  )
}
