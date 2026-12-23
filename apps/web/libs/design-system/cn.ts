import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";
import { MOTION_PHASES, scaleTokens } from "./product-tokens";

// tailwind-merge only knows Tailwind's built-in size names; unregistered, `text-caption` reads as
// a colour and `cn("text-caption", "text-muted-foreground")` silently drops the size.
const tokenTextSizes = Object.keys(scaleTokens)
  .filter((name) => name.startsWith("text-"))
  .map((name) => name.slice("text-".length));

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [{ text: tokenTextSizes }],
      duration: [{ duration: [...MOTION_PHASES] }],
      ease: [{ ease: [...MOTION_PHASES] }],
    },
  },
});

/**
 * Merge Tailwind classes with clsx. Standard shadcn/ui utility.
 * Usage: cn("px-4 py-2", isActive && "bg-coral", className)
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
