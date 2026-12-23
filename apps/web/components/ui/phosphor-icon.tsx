import { forwardRef } from "react";
import type { Icon, IconWeight } from "@phosphor-icons/react";
import type { LucideIcon, LucideProps } from "lucide-react";

function kebabName(icon: Icon) {
  return (icon.displayName ?? "")
    .replace(/Icon$/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .toLowerCase();
}

// Workaround: Phosphor has nothing between Regular (16/256, 1px at 16px) and Bold (24/256, 1.5px). An outline of 5 units
// on the Regular paths draws them at 21/256, about 1.3px at 16px, the weight of the icons beside text in Linear or Claude.
const REGULAR_OUTLINE = { stroke: "currentColor", strokeWidth: 5, strokeLinejoin: "round" } as const;

function isFilled(fill: LucideProps["fill"]) {
  return !!fill && fill !== "none" && fill !== "transparent";
}

/**
 * A Phosphor icon behind the `LucideIcon` type every caller already uses. Phosphor draws with `fill`, so a caller's
 * `fill` picks the Fill weight instead of reaching the <svg>, and the stroke props are dropped (they would outline
 * every path). Defaults to 24px like Lucide; Phosphor's own default is 1em. `data-icon` carries the Phosphor name, which
 * tests use to find an icon now that there is no `lucide-*` class.
 */
export function phosphorIcon(icon: Icon, weight: IconWeight = "regular"): LucideIcon {
  const Phosphor = icon;
  const name = kebabName(icon);
  const PhosphorIcon = forwardRef<SVGSVGElement, Omit<LucideProps, "ref">>(
    ({ size = 24, fill, stroke: _stroke, strokeWidth: _strokeWidth, absoluteStrokeWidth: _absoluteStrokeWidth, ...props }, ref) => (
      <Phosphor ref={ref} data-icon={name} size={size} weight={isFilled(fill) ? "fill" : weight} {...(isFilled(fill) || weight !== "regular" ? {} : REGULAR_OUTLINE)} {...props} />
    )
  );
  PhosphorIcon.displayName = icon.displayName;
  return PhosphorIcon;
}
