import { type RuleView, viewOfZernioRule } from '../setup/rule-view';
import { minutesOf } from './contract';

/**
 * A rule of Zernio as the Rules page draws it: when it checks, which ads it looks at, what it matches, and what it does after that.
 * Built from Zernio's own rule body, so that it holds every rule: one that the form cannot edit is drawn too.
 * Client-safe: it must not reach the database or a key. Words come later, in the web app.
 */

/** The parts of a Zernio rule that the diagram reads. */
export interface DiagramSource {
  status: string;
  trigger?: unknown;
  subjects: { each: string; filters?: unknown; campaignIds?: unknown; groups?: unknown };
  conditions: unknown;
  alert?: unknown;
  steps: ReadonlyArray<{ type: string } & Record<string, unknown>>;
  limits?: unknown;
}

/** One step that changes ads, as Zernio writes it: only the plain values. */
export interface DiagramChange {
  type: string;
  /** `+20%` or `-20%`: the change by a percentage. */
  by?: string;
  /** What a change by a percentage stops at, for an increase (`max`) or a decrease (`min`). */
  stopsAt?: number;
  amount?: number;
  target?: string;
}

export interface DiagramLimits {
  cooldown?: string;
  maxChangesPerDay?: number;
  maxChangesPerObject?: number;
}

export interface RuleDiagram {
  /** The first three boxes: the schedule, the ads it looks at, and the conditions. `change` is always null here: see `changes`. */
  view: RuleView;
  startsAt: string | null;
  endsAt: string | null;
  quietHours: { from: string; to: string } | null;
  /** How many campaigns the rule is limited to; 0 for the whole ad account. */
  campaigns: number;
  /** How many groups of objects the rule judges together; 0 for none. */
  groups: number;
  /** Filters of the rule that the view cannot read. */
  hiddenFilters: number;
  /** How many campaigns it leaves out, and how many ad sets and ads it is limited to, by their ids. */
  scope: { excludedCampaigns: number; adSets: number; ads: number };
  /** Set when the rule asks people before it changes ads. */
  approval: { to: string[]; expiresIn: string | null } | null;
  /** What it does to ads, in order. Empty for a rule that only alerts. */
  changes: DiagramChange[];
  limits: DiagramLimits | null;
  /** True when the rule sends a notification. */
  notifies: boolean;
  /** The currency of the rule's ad account, for the money values of its conditions (`spend is above 100 USD`). Absent when not known. */
  currency?: string;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);
const count = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const DURATION = /^\d{1,5}[mhd]$/;
const minutesOfDuration = (value: unknown): number | null => (typeof value === 'string' && DURATION.test(value) ? minutesOf(value) : null);

/** An instant that a date picker can show; anything else is left out. */
const instant = (value: unknown): string | null => {
  const found = text(value);
  return found && !Number.isNaN(Date.parse(found)) ? found : null;
};

const ALERT_STEP = 'notify.send';
const APPROVAL_STEP = 'approval.request';

function changeOf(step: Record<string, unknown>): DiagramChange {
  const by = text(step.by);
  const stopsAt = count(by?.startsWith('-') ? step.min : step.max);
  return {
    type: String(step.type),
    ...(by ? { by } : {}),
    ...(stopsAt === undefined ? {} : { stopsAt }),
    ...(count(step.amount) === undefined ? {} : { amount: count(step.amount) }),
    ...(text(step.target) ? { target: text(step.target) } : {}),
  };
}

function limitsOf(value: unknown): DiagramLimits | null {
  if (!isObject(value)) return null;
  const limits: DiagramLimits = {
    ...(text(value.cooldown) ? { cooldown: text(value.cooldown) } : {}),
    ...(count(value.maxChangesPerDay) === undefined ? {} : { maxChangesPerDay: count(value.maxChangesPerDay) }),
    ...(count(value.maxChangesPerObject) === undefined ? {} : { maxChangesPerObject: count(value.maxChangesPerObject) }),
  };
  return Object.keys(limits).length > 0 ? limits : null;
}

/** The three id filters that the form writes: the campaigns left out, the ad sets and the ads kept. Another operator is a filter the page cannot show as scope. */
const SCOPE_FILTERS: Record<string, string> = { campaign_id: 'not_in', adset_id: 'in', ad_id: 'in' };
const isScopeFilter = (filter: unknown): filter is { field: string; values: unknown[] } =>
  isObject(filter) && SCOPE_FILTERS[String(filter.field)] === filter.op && Array.isArray(filter.values);
const scopeFilters = (filters: unknown) => (Array.isArray(filters) ? filters.filter(isScopeFilter) : []);
const otherFilters = (filters: unknown) => (Array.isArray(filters) ? filters.filter((filter) => !isScopeFilter(filter)) : []);
/** How many ids the scope filters on one field hold, summed. */
const idsOf = (filters: unknown, field: string) =>
  scopeFilters(filters).reduce((sum, filter) => (filter.field === field ? sum + filter.values.length : sum), 0);

/** The diagram with its ad account's currency, when the account has one. */
export const withCurrency = (diagram: RuleDiagram, currency: string | null | undefined): RuleDiagram =>
  currency ? { ...diagram, currency } : diagram;

/** Zernio's rule body as a diagram. What it cannot read is left out, never guessed. */
export function diagramOf(rule: DiagramSource): RuleDiagram {
  const trigger = isObject(rule.trigger) ? rule.trigger : {};
  const quiet = isObject(trigger.quietHours) ? trigger.quietHours : null;
  const approvalStep = rule.steps.find(({ type }) => type === APPROVAL_STEP);
  const limits = limitsOf(rule.limits);
  const everyMinutes = minutesOfDuration(trigger.every);
  const view = viewOfZernioRule({
    level: rule.subjects.each,
    filters: otherFilters(rule.subjects.filters),
    conditions: rule.conditions,
    lifecycle: rule.alert,
    actions: rule.steps,
    schedule: { times: trigger.times, everyMinutes },
    // The wait of a rule is a limit of its changes, drawn in the change box. Here it stays out of the alert's lines.
    cooldownMinutes: 0,
    enabled: rule.status === 'active',
  });
  const to = approvalStep && Array.isArray(approvalStep.to) ? approvalStep.to.filter((one): one is string => typeof one === 'string') : [];
  return {
    view,
    startsAt: instant(trigger.startsAt),
    endsAt: instant(trigger.endsAt),
    quietHours: quiet && text(quiet.from) && text(quiet.to) ? { from: String(quiet.from), to: String(quiet.to) } : null,
    campaigns: Array.isArray(rule.subjects.campaignIds) ? rule.subjects.campaignIds.length : 0,
    groups: Array.isArray(rule.subjects.groups) ? rule.subjects.groups.length : 0,
    // The scope filters are drawn as the scope, not as filters the page cannot show.
    hiddenFilters: Math.max(0, otherFilters(rule.subjects.filters).length - view.filters.length),
    scope: {
      excludedCampaigns: idsOf(rule.subjects.filters, 'campaign_id'),
      adSets: idsOf(rule.subjects.filters, 'adset_id'),
      ads: idsOf(rule.subjects.filters, 'ad_id'),
    },
    approval: approvalStep ? { to, expiresIn: text(approvalStep.expiresIn) ?? null } : null,
    changes: rule.steps.filter(({ type }) => type !== ALERT_STEP && type !== APPROVAL_STEP).map(changeOf),
    limits,
    notifies: rule.steps.some(({ type }) => type === ALERT_STEP),
  };
}
