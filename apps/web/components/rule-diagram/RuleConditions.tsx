import type { ViewGroup, ViewLeaf, ViewUnknown } from '@madison/core/madison/setup/rule-view';
import { MATCH_WORDS, MatchBar } from './MatchBar';
import { conditionWords, isGroup, shownGroup } from './rule-condition-words';

/**
 * The conditions of a rule, wherever a rule is shown: one row for each condition, and one box for each group, with a bar down its side
 * that says AND or OR as in the form. Between two groups a line says it again. A rule of one condition has no bar and no box.
 */

function Row({ condition, currency }: { condition: ViewLeaf | ViewUnknown; currency?: string }) {
  const { text, time, says } = conditionWords(condition, currency);
  // Zernio's own words are the same for a screen reader.
  if (says === text) return <span className="wrap-anywhere text-foreground">{text}</span>;
  return (
    <>
      <span className="sr-only">{says}</span>
      {/* The time goes under the condition when the two do not fit on one line. */}
      <span aria-hidden className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="min-w-0 wrap-anywhere text-foreground">{text}</span>
        {time ? <span className="min-w-0 wrap-anywhere text-muted-foreground">{time}</span> : null}
      </span>
    </>
  );
}

function Divider({ word }: { word: string }) {
  return (
    <span aria-hidden className="flex items-center gap-2 py-1 text-foreground">
      <span className="h-px flex-1 bg-muted-foreground/25" />
      <span className="font-mono text-xs font-medium tracking-widest">{word}</span>
      <span className="h-px flex-1 bg-muted-foreground/25" />
    </span>
  );
}

function Group({ group, currency, outer = false }: { group: ViewGroup; currency?: string; outer?: boolean }) {
  const { match, items } = group;
  const { bar, says } = MATCH_WORDS[match];
  const [first] = items;
  if (items.length === 1 && !isGroup(first)) return <Row condition={first} currency={currency} />;
  const list = (
    <ul aria-label={says} className="flex min-w-0 flex-1 flex-col gap-1.5">
      {items.map((item, index) => (
        <li key={index}>
          {index > 0 && isGroup(item) && isGroup(items[index - 1]) ? <Divider word={bar} /> : null}
          {isGroup(item) ? <Group group={item} currency={currency} /> : <Row condition={item} currency={currency} />}
        </li>
      ))}
    </ul>
  );
  // The lines between the groups of the rule's own list join them: a bar around all of them would say the same.
  if (outer && items.every(isGroup)) return list;
  return (
    <div className="flex items-stretch overflow-hidden rounded-md border border-muted-foreground/25">
      <MatchBar match={match} className="w-7 rounded-none border-y-0 border-l-0 border-r border-muted-foreground/25" />
      <div className="flex min-w-0 flex-1 p-2">{list}</div>
    </div>
  );
}

/** The text has the size of the place it stands in. */
export function RuleConditions({ group, currency, className }: { group: ViewGroup; currency?: string; className?: string }) {
  const shown = shownGroup(group);
  if (!shown) return null;
  return (
    <div className={className}>
      <Group group={shown} currency={currency} outer />
    </div>
  );
}
