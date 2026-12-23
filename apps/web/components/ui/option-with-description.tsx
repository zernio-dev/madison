import type { ReactNode } from "react"

/** A menu or list option's label with a caption under it. `data-option-label` lets a searchable list match the label only. */
export function OptionWithDescription({ children, description }: { children: ReactNode; description: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span data-option-label>{children}</span>
      <span className="type-caption">{description}</span>
    </span>
  )
}
