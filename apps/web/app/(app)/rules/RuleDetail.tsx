import { useEffect, useRef, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { ArrowLeft, Copy, ExternalLink, Pencil } from '@/components/ui/icons';
import type { UserRule } from '@madison/core/madison/user-rules/contract';
import { RuleDiagram } from '@/components/rule-diagram/RuleDiagram';
import { browserTimeZone } from '../chat/chat-api';
import { RuleName } from './RuleName';
import { checkedText } from './RuleRow';
import { levelLabel } from './rule-words';

type Shown = Pick<UserRule, 'name' | 'platform' | 'active' | 'lastCheckAt' | 'diagram' | 'editUrl'>;

/** Why the page leaves a rule to Zernio, for a rule that the form cannot open. */
export const zernioOnly = (rule: Pick<UserRule, 'level' | 'monitoring' | 'notInForm'>) =>
  `${levelLabel(rule.level)}. ${rule.notInForm ? `Madison cannot edit a rule with ${rule.notInForm} yet.` : rule.monitoring ? 'It has settings that this page does not show.' : 'It can change ads.'} Edit it in Zernio.`;

/**
 * One rule opened from the list: its whole flow as Zernio draws it, and a link to edit it in Zernio. Where the page edits rules,
 * `children` is the switch, `follow` is Madison's follow switch of a person's rule, `onEdit` opens the form and `onDuplicate` opens it with a copy; with `readOnly` the view shows only whether the rule is on. Escape and Back close it.
 */
export function RuleDetail({
  rule,
  onBack,
  onEdit = null,
  onDuplicate = null,
  actions = null,
  readOnly = false,
  note = null,
  keepOpen = false,
  follow = null,
  children,
}: {
  rule: Shown;
  onBack: () => void;
  onEdit?: (() => void) | null;
  /** Opens the form with a copy of the rule. */
  onDuplicate?: (() => void) | null;
  /** More buttons next to Edit, such as Delete. */
  actions?: ReactNode;
  readOnly?: boolean;
  /** Why the page leaves this rule to Zernio. */
  note?: string | null;
  /** A dialog is open over the view: Escape belongs to it. */
  keepOpen?: boolean;
  /** A row under the header: Madison's follow switch of a person's rule, or the usual spend that the limits of Madison's own rule come from. */
  follow?: ReactNode;
  children?: ReactNode;
}) {
  const timeZone = browserTimeZone();
  const section = useRef<HTMLElement>(null);
  // The row that was clicked is gone: the keyboard starts at the rule.
  useEffect(() => section.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    if (keepOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onBack();
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [keepOpen, onBack]);
  return (
    <section ref={section} tabIndex={-1} aria-label={rule.name} className="flex flex-col gap-3 outline-hidden">
      <div>
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft aria-hidden /> Rules
        </Button>
      </div>
      <div className="overflow-hidden rounded-lg border border-border bg-card text-card-foreground">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-3 py-2">
          {/* On a phone the name has a line of its own: the buttons would leave it no room. */}
          <div className="min-w-0 basis-full md:basis-auto md:flex-1">
            <RuleName name={rule.name} platform={rule.platform} wrap />
          </div>
          <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">{checkedText(rule, timeZone)}</span>
          {readOnly ? <span className={rule.active ? 'font-medium' : 'text-muted-foreground'}>{rule.active ? 'On' : 'Paused'}</span> : null}
          {children}
          {onEdit ? (
            <Button variant="outline" size="sm" onClick={onEdit} aria-label={`Edit ${rule.name}`}>
              <Pencil aria-hidden /> Edit
            </Button>
          ) : null}
          {onDuplicate ? (
            <Button variant="outline" size="sm" onClick={onDuplicate} aria-label={`Duplicate ${rule.name}`}>
              <Copy aria-hidden /> Duplicate
            </Button>
          ) : null}
          {actions}
          {rule.editUrl ? (
            <Button variant="outline" size="sm" asChild>
              <a href={rule.editUrl} target="_blank" rel="noreferrer">
                Edit in Zernio
                <ExternalLink aria-hidden />
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            </Button>
          ) : null}
        </div>
        {follow}
        <div className="px-2 py-1">
          <RuleDiagram diagram={rule.diagram} platform={rule.platform} timeZone={timeZone} name={rule.name} />
          {note ? <p className="px-1 pb-2 text-sm text-muted-foreground">{note}</p> : null}
        </div>
      </div>
    </section>
  );
}
