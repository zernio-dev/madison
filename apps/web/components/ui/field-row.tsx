import type { ReactNode } from "react";
import type { LucideIcon } from "@/components/ui/icons";
import { cn } from "@/libs/design-system";
import { Card } from "./card";

const VARIANTS = {
  // Under the new look a detail row reads like a property list: a fixed label column, the value and its description on one line,
  // the description wrapping under the value when both do not fit (never a third column).
  detail: {
    row: "py-2 look-v2:min-h-(--size-control-md) look-v2:flex-row look-v2:items-baseline look-v2:justify-start look-v2:gap-3 look-v2:py-1 look-v2:sm:justify-start look-v2:sm:gap-3 look-v2:in-data-field-group:grid look-v2:in-data-field-group:grid-cols-subgrid",
    labelBox: "look-v2:w-28 look-v2:shrink-0 look-v2:in-data-field-group:w-auto",
    label: "type-caption",
    description: "look-v2:hidden",
    value: "look-v2:flex look-v2:min-w-0 look-v2:shrink look-v2:flex-wrap look-v2:items-baseline look-v2:gap-x-2 look-v2:gap-y-0.5 look-v2:text-left look-v2:sm:max-w-none look-v2:sm:text-left look-v2:[&>*]:min-w-0 look-v2:[&>*]:max-w-full",
  },
  // A switch stays on the right on phones too; wider controls (selects, inputs) stack under the text there.
  setting: { row: "py-3 look-v2:py-2 max-sm:has-[[role=switch]]:flex-row max-sm:has-[[role=switch]]:items-center max-sm:has-[[role=switch]]:justify-between max-sm:has-[[role=switch]]:gap-4", labelBox: "", label: "type-label", description: "", value: "shrink-0" },
} as const;

interface FieldRowProps {
  label: ReactNode;
  description?: ReactNode;
  /** Shown before the label. Give every row of a group an icon, or none of them. */
  icon?: LucideIcon;
  children?: ReactNode;
  /** Id of the control, so clicking the label focuses or toggles it. */
  htmlFor?: string;
  /** `detail` (default) is a read-only fact with a muted label; `setting` is a label and description beside a control. */
  variant?: keyof typeof VARIANTS;
  className?: string;
}

/** Label (and description) left, value or control right, stacked on phones. Renders nothing when `children` is empty, so optional values can be passed straight through. */
export function FieldRow({ label, description, icon: Icon, children, htmlFor, variant = "detail", className }: FieldRowProps) {
  if (children === null || children === undefined || children === false || children === "") return null;
  const styles = VARIANTS[variant];
  // Baseline, with the icon centred apart: the row lines its label up with the value by baseline, and an icon has none.
  const labelClass = cn("flex items-baseline gap-1.5", styles.label);
  const labelContent = (
    <>
      {Icon && <Icon className="size-3.5 shrink-0 self-center" aria-hidden />}
      <span>{label}</span>
    </>
  );
  return (
    <div className={cn("flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4", styles.row, className)}>
      <div className={cn("min-w-0", styles.labelBox)}>
        {htmlFor ? (
          <label htmlFor={htmlFor} className={labelClass}>{labelContent}</label>
        ) : (
          <span className={labelClass}>{labelContent}</span>
        )}
        {description && <p className={cn("mt-0.5 type-caption", styles.description)}>{description}</p>}
      </div>
      <div className={cn("min-w-0 max-w-full break-words wrap-anywhere type-body sm:max-w-[60%] sm:text-right", styles.value)}>
        {children}
        {/* Two looks: a detail row's description follows its value under the new look. */}
        {description && variant === "detail" && <span className="hidden type-caption look-v2:inline">{description}</span>}
      </div>
    </div>
  );
}

/**
 * A card of FieldRows separated by dividers. Under the new look the labels share one column as wide as the longest of
 * them, up to 40% of the card, so no label or value is cut while the card has room.
 */
export function FieldGroup({ children, className }: { children: ReactNode; className?: string }) {
  return <Card data-field-group className={cn("min-w-0 divide-y divide-border [&>*]:px-4 look-v2:grid look-v2:grid-cols-[fit-content(40%)_minmax(0,1fr)] look-v2:[&>*]:col-span-full look-v2:divide-y-0 look-v2:py-1 look-v2:[&>*]:px-2 look-v2:in-data-[slot=section]:border-0 look-v2:in-data-[slot=section]:py-0 look-v2:in-data-[slot=section]:[&>*]:px-0", className)}>{children}</Card>;
}
