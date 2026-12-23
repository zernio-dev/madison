/**
 * Zernio Design System – Shared style patterns.
 *
 * Centralized Tailwind class strings for recurring UI patterns.
 * Use with cn() for conditional merging:
 *   import { styles } from "@/libs/design-system";
 *   <div className={cn(styles.card, className)} />
 */

// Small label/tag, e.g. "POPULAR", "API-FIRST", section headers
export const badge =
  "inline-flex items-center text-xs font-mono tracking-wider uppercase rounded-xs px-1 py-0.5 bg-coral-tint border border-coral/15 text-coral";

export const card =
  "bg-bg-raised border border-border-default rounded-lg";

export const cardHover =
  "bg-bg-raised border border-border-default rounded-lg hover:border-text-tertiary/30 transition-all shadow-xs";

export const stickyHeader =
  "sticky top-0 z-50 backdrop-blur-md bg-bg-card-strong/85 border-b border-border-default";

export const btnPrimary =
  "bg-coral hover:bg-coral-hover text-white font-semibold rounded-md transition-colors font-mono";

export const btnSecondary =
  "bg-bg-raised hover:bg-cream-muted/50 text-text-primary border border-border-default rounded-md transition-colors font-mono";

export const btnOutline =
  "border border-bg-inverse text-text-primary hover:bg-bg-inverse hover:text-white rounded-md transition-colors font-mono";

export const avatarFallback =
  "bg-coral/15 text-coral flex justify-center items-center rounded-full font-medium font-mono";

export const pageBase =
  "min-h-screen font-mono relative overflow-x-clip bg-bg-page text-text-primary";

export const textMuted = "text-text-tertiary";
export const textPrimary = "text-text-primary";

export const featuredBorder = "border-2 border-coral";
export const featuredBg = "bg-coral/4";
export const featuredText = "text-coral";

/** Green checkmark for benefit/positive items */
export const listCheck = "text-emerald-500 shrink-0";
/** Red x mark for pain point/negative items */
export const listX = "text-red-400 shrink-0";

export const styles = {
  badge,
  card,
  cardHover,
  stickyHeader,
  btnPrimary,
  btnSecondary,
  btnOutline,
  avatarFallback,
  pageBase,
  textMuted,
  textPrimary,
  featuredBorder,
  featuredBg,
  featuredText,
  listCheck,
  listX,
} as const;
