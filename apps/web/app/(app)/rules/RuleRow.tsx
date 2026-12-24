import { formatDateTime } from '@madison/core/madison/format';
import type { UserRule } from '@madison/core/madison/user-rules/contract';
import { ruleSummary } from '@/components/rule-diagram/rule-diagram-model';
import { WarningMark } from '@/components/ui/marks';
import { browserTimeZone } from '../chat/chat-api';
import { followText } from './FollowSwitch';
import { RuleName } from './RuleName';

export type ShownRule = Pick<UserRule, 'id' | 'name' | 'platform' | 'active' | 'lastCheckAt' | 'diagram'> &
  Pick<Partial<UserRule>, 'follows'>;

/** "Checked 16 Dec, 10:00", or that the rule has not run yet. */
export const checkedText = ({ lastCheckAt }: Pick<ShownRule, 'lastCheckAt'>, timeZone: string) =>
  lastCheckAt ? `Checked ${formatDateTime({ iso: lastCheckAt, timeZone })}` : 'Not checked yet';

/** A rule that changes ads and asks nobody: a person should see it in the list, not only after opening it. */
const changesAlone = ({ diagram }: Pick<ShownRule, 'diagram'>) => diagram.changes.length > 0 && !diagram.approval;

/** A rule with filters that the page cannot show: the line of the row does not say all of it, and it is never cut off. */
const hidesMore = ({ diagram }: Pick<ShownRule, 'diagram'>) => diagram.hiddenFilters > 0;

/**
 * One rule in the list: platform, name, its conditions on one line, whether it is on and when it last ran, and "Not followed" when a
 * person switched Madison's follow switch off. No diagram: a click (or Enter)
 * opens the rule, where the whole flow is drawn.
 */
export function RuleRow({
  rule,
  onOpen,
  focus = false,
}: {
  rule: ShownRule;
  onOpen: () => void;
  /** Takes the focus when it appears: the rule that was closed. */ focus?: boolean;
}) {
  const timeZone = browserTimeZone();
  const summary = ruleSummary(rule.diagram);
  return (
    <li className="rounded-lg border border-border bg-card text-card-foreground transition-colors hover:bg-accent">
      <button
        type="button"
        onClick={onOpen}
        autoFocus={focus}
        className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <RuleName name={rule.name} platform={rule.platform} />
          <span title={summary} className="type-caption truncate text-muted-foreground">
            {summary}
          </span>
        </span>
        <span className="hidden whitespace-nowrap text-xs tabular-nums text-muted-foreground md:inline">{checkedText(rule, timeZone)}</span>
        {hidesMore(rule) ? (
          <span className="whitespace-nowrap text-xs font-medium text-foreground">
            <WarningMark />
            More in Zernio
          </span>
        ) : null}
        {changesAlone(rule) ? (
          <span className="whitespace-nowrap text-xs font-medium text-foreground">
            <WarningMark />
            Changes ads alone
          </span>
        ) : null}
        {rule.follows === false ? (
          <span title={followText(false)} className="whitespace-nowrap text-xs text-muted-foreground">
            Not followed
          </span>
        ) : null}
        <span className={rule.active ? 'font-medium' : 'text-muted-foreground'}>{rule.active ? 'On' : 'Paused'}</span>
      </button>
    </li>
  );
}
