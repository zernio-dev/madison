import type { ReactNode } from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Info, type LucideIcon } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/libs/design-system";
import { reloadKeepingWayBack } from '@/components/dashboard/signed-out/signed-out';

export type CalloutTone = "neutral" | "info" | "success" | "warning" | "danger";

const TONE_STYLES: Record<CalloutTone, { box: string; icon: string; defaultIcon: LucideIcon }> = {
  neutral: { box: "bg-muted/40 border-border text-foreground look-v2:text-muted-foreground", icon: "text-muted-foreground", defaultIcon: Info },
  info: { box: "bg-info-subtle border-info-border text-info", icon: "text-info", defaultIcon: Info },
  success: { box: "bg-success-subtle border-success-border text-success", icon: "text-success", defaultIcon: CheckCircle2 },
  warning: { box: "bg-warning-subtle border-warning-border text-warning", icon: "text-warning", defaultIcon: AlertTriangle },
  danger: { box: "bg-danger-subtle border-danger-border text-danger", icon: "text-danger", defaultIcon: AlertCircle },
};

// Callers pass `outline` buttons; under the new look the notice is bare text, so its action reads as a link.
const CALLOUT_ACTION = "shrink-0 look-v2:[&_[data-variant=outline]]:h-auto look-v2:[&_[data-variant=outline]]:border-transparent look-v2:[&_[data-variant=outline]]:bg-transparent! look-v2:[&_[data-variant=outline]]:p-0 look-v2:[&_[data-variant=outline]]:underline look-v2:[&_[data-variant=outline]]:underline-offset-2";

interface CalloutProps {
  tone?: CalloutTone;
  title?: ReactNode;
  /** Defaults to the tone's icon; `false` hides it. */
  icon?: LucideIcon | false;
  action?: ReactNode;
  /** Puts the action under the text instead of beside it, for one too long to share a line in a drawer or on a phone. */
  actionBelow?: boolean;
  children?: ReactNode;
  className?: string;
  /** Defaults to "alert" for danger only: a live region re-announces every mounted copy, so static notices stay silent. */
  role?: "alert" | "status" | "note";
  /** Keeps the tinted box and the outline button under the new look, for a notice that spans a table row and must stand out from it. */
  filled?: boolean;
}

/** A notice for inline info, success, warnings and errors: a tinted box today, bare coloured text under the new look. */
export function Callout({ tone = "neutral", title, icon, action, actionBelow, children, className, role, filled = false }: CalloutProps) {
  const style = TONE_STYLES[tone];
  const Icon = icon === false ? null : (icon ?? style.defaultIcon);
  const actionClassName = filled ? "shrink-0 self-center" : CALLOUT_ACTION;

  return (
    <div
      data-slot="callout"
      role={role ?? (tone === "danger" ? "alert" : undefined)}
      className={cn("flex items-start gap-3 rounded-lg border px-4 py-3 text-sm", filled ? "look-v2:gap-1.5 look-v2:rounded-md" : "look-v2:gap-1.5 look-v2:border-0 look-v2:bg-transparent look-v2:p-0", style.box, className)}
    >
      {Icon && <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", style.icon)} aria-hidden />}
      <div className="min-w-0 flex-1 space-y-1">
        {title && <p className="font-semibold look-v2:font-medium">{title}</p>}
        {children && <div>{children}</div>}
        {action && actionBelow && <div className={actionClassName}>{action}</div>}
      </div>
      {action && !actionBelow && <div className={actionClassName}>{action}</div>}
    </div>
  );
}

/** A read that failed, with a Retry button when the caller can run it again. */
export function RetryCallout({ children, onRetry, className }: { children: ReactNode; onRetry?: () => void; className?: string }) {
  return (
    <Callout tone="danger" className={className} action={onRetry && <Button size="sm" variant="outline" onClick={onRetry}>Retry</Button>}>
      {children}
    </Callout>
  );
}

/** The tab runs code older than the server accepts: nothing was done, and a reload fixes it. */
export function ReloadCallout({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <Callout tone="info" className={className} action={<Button size="sm" variant="outline" onClick={reloadKeepingWayBack}>Reload</Button>}>
      {children}
    </Callout>
  );
}
