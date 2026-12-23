import { useId } from 'react';
import { Switch } from '@/components/ui/switch';
import type { UserRule } from '@madison/core/madison/user-rules/contract';

/** What the switch means, in one line under it. */
export const followText = (follows: boolean) =>
  follows
    ? "Madison reads this rule's alerts and raises them as problems."
    : "Madison ignores this rule's alerts. The rule still runs in Zernio.";

/**
 * "Madison follows this rule", on a person's rule: whether Madison reads its alerts. It changes only Madison's own data, never the rule
 * in Zernio. Switched off, the rule's open problems close; switched on again, Madison starts fresh at its next hourly check.
 */
export function FollowSwitch({
  rule,
  pending,
  onChange,
}: {
  rule: Pick<UserRule, 'name' | 'follows'>;
  pending: boolean;
  onChange: (follows: boolean) => void;
}) {
  const label = useId();
  const help = useId();
  const follows = rule.follows ?? true;
  return (
    <div className="flex items-start gap-3 border-b border-border px-3 py-2">
      <Switch
        className="mt-0.5"
        aria-labelledby={label}
        aria-describedby={help}
        checked={follows}
        disabled={pending}
        onCheckedChange={onChange}
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span id={label} className="text-sm font-medium">
          Madison follows this rule
        </span>
        <span id={help} className="text-xs text-muted-foreground">
          {followText(follows)}
        </span>
      </div>
    </div>
  );
}
