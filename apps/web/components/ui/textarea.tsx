import * as React from "react"

import { cn } from "@/libs/utils/cn"

/** The look of a multi-line field, for one that cannot be a `<textarea>`. */
const textareaClassName =
  "look-v2:focus-visible:border-ring look-v2:focus-visible:ring-0 look-v2:focus-visible:ring-offset-0 flex min-h-16 w-full rounded-md border border-input bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50"

const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.ComponentProps<"textarea">
>(({ className, ...props }, ref) => {
  return (
    <textarea
      data-slot="textarea"
      className={cn(textareaClassName, className)}
      ref={ref}
      {...props}
    />
  )
})
Textarea.displayName = "Textarea"

export { Textarea, textareaClassName }
