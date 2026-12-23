'use client';

import { useMutation } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { ConfirmDialog, useConfirm } from '@/components/ui/confirm-dialog';
import type { FilterOption } from '@/components/ui/filter-dropdown';
import { FormView } from '@/components/ui/form-view';
import type { FormViewField, FormViewSetValue } from '@/components/ui/form-view-types';
import { SelectField } from '@/components/ui/select';
import { SubNav } from '@/components/ui/sub-nav';
import {
  MAX_CHANGES_PER_DAY,
  MAX_LOWER_PERCENT,
  NO_SCOPE,
  MAX_RAISE_PERCENT,
  minutesOf,
  RULE_DAYS,
  RULE_NAME_MAX,
  RULE_WORDS_MAX,
  type RuleAccount,
  type RuleDraft,
  type UserRule,
} from '@madison/core/madison/user-rules/contract';
import { diagramOfDraft } from '@madison/core/madison/user-rules/draft-diagram';
import { withCurrency } from '@madison/core/madison/user-rules/rule-diagram';
import { RuleDiagram } from '@/components/rule-diagram/RuleDiagram';
import { browserTimeZone } from '../chat/chat-api';
import { MADISON_PLATFORM_ICONS, MADISON_PLATFORM_LABELS, useAccountFacts } from '../platform';
import { QuietHoursField } from './QuietHoursField';
import { ScopeField } from './ScopeField';
import { ConditionsField } from './ConditionsField';
import { FiltersField } from './FiltersField';
import {
  ALERT_ONLY,
  AT_TIMES,
  conditionsProblem,
  draftOf,
  fieldErrorOf,
  filtersProblem,
  initialForm,
  isExactChange,
  isPercentChange,
  isTargetChange,
  ruleChanged,
  type RuleAction,
  type RuleForm,
  writtenForm,
} from './rule-form';
import { changeLabel, dayLabel, durationLabel, everyLabel, levelLabel, OWNER_CHANGES_ADS } from './rule-words';
import { type ModelNeed, OpenLogin, WriteRule } from './RuleWords';
import { createRule, draftFromWords, RuleSaveError, updateRule } from './rules-api';

const DIRECTION_OPTIONS: FilterOption[] = [
  { value: 'decrease', label: 'Lower it' },
  { value: 'increase', label: 'Raise it' },
];
const TARGET_OPTIONS: FilterOption[] = [
  { value: 'cpa', label: 'Target CPA' },
  { value: 'roas', label: 'Target ROAS' },
];
const APPROVAL_OPTIONS: FilterOption[] = [
  { value: 'ask', label: 'Ask me before each change' },
  { value: 'automatic', label: 'Change ads automatically' },
];
/** The two ways to make a rule, in one panel. Both fill in the same form. */
type Way = 'words' | 'form';
const WAYS: Array<{ value: Way; label: string }> = [
  { value: 'words', label: 'Describe it' },
  { value: 'form', label: 'Set it up manually' },
];
const WORDS_EXAMPLE = 'Tell me when a campaign spends twice its usual in a day';
const COOLDOWNS = ['1d', '3d', '7d', '14d', '30d'];
const ROAS_HELP = 'ROAS is a ratio: write 3 for 300%.';
const DAY_OPTIONS: FilterOption[] = RULE_DAYS.map((day) => ({ value: day, label: dayLabel(day) }));
const atTimes = ({ every }: RuleForm) => every === AT_TIMES;

/** Two accounts of one platform are told apart by their ids. */
function accountOptions(accounts: readonly RuleAccount[]): FilterOption[] {
  return accounts.map(({ customerId, platform }) => ({
    value: customerId,
    platform: MADISON_PLATFORM_ICONS[platform],
    label:
      accounts.filter((one) => one.platform === platform).length > 1
        ? `${MADISON_PLATFORM_LABELS[platform]} (${customerId})`
        : MADISON_PLATFORM_LABELS[platform],
  }));
}

/** A saved value that is not offered stays in the list until someone picks another. */
const withCurrent = <T extends string>(offered: readonly T[], current: T): T[] =>
  offered.includes(current) ? [...offered] : [current, ...offered];
const positive = (value: number | null) => (value !== null && value <= 0 ? 'Give an amount above 0.' : null);

const setAll = (setValue: FormViewSetValue<RuleForm>, values: RuleForm) => {
  for (const name of Object.keys(values) as Array<keyof RuleForm>) setValue(name, values[name]);
};

/**
 * The side panel that makes or edits a rule. `rule` null opens it empty. With `describe` it starts at the person's own words: Madison
 * writes one rule from them (`POST /api/rules/draft`, which saves nothing) and the form shows it, filled in. The save is the person's
 * own click; Zernio checks the rule and says what is wrong.
 * A rule that changes ads is saved paused: the list turns it on, after the person saw what it would change.
 */
export function RuleDialog({
  rule,
  proposal = null,
  describe,
  builder = false,
  canChangeAds = true,
  accounts,
  refresh,
  onSaved,
  onClose,
}: {
  rule: UserRule | null;
  /** Fills in a new rule with what Madison proposes. It is saved only by the person's click, like any other. */
  proposal?: RuleDraft | null;
  /** Offers the two ways to make a new rule. `needs`: what Madison misses to write one from words; the form works without it. */
  describe?: { needs: ModelNeed | null };
  /** The whole form, as the Rules page has it: the choice of campaigns, ad sets and ads, quiet hours and the preview. The card of the chat leaves it off. */
  builder?: boolean;
  /** False for a member of a cloud workspace: a rule of theirs only sends alerts. */
  canChangeAds?: boolean;
  /** At least one. */
  accounts: readonly RuleAccount[];
  /** Reads the list again, so that the next opening has what is in Zernio now. */
  refresh: () => Promise<unknown>;
  onSaved?: (rule: UserRule) => void;
  onClose: () => void;
}) {
  const [requestId] = useState(() => crypto.randomUUID());
  /** Set while the second confirmation of the automatic choice is open: it picks that choice. */
  const [pickAutomatic, setPickAutomatic] = useState<{ pick: () => void } | null>(null);
  const alertsOnly = rule?.monitoring ?? false;
  const confirm = useConfirm();
  const [way, setWay] = useState<Way>(describe ? 'words' : 'form');
  /** The first field takes the focus when the panel opens and when Madison filled in the form, not when the person picks a way. */
  const [focusFirst, setFocusFirst] = useState(true);
  /** What Madison wrote last: the form as it was then, and the reason for its numbers. */
  const [written, setWritten] = useState<{ form: RuleForm; why: string } | null>(null);
  const write = useMutation({ mutationFn: draftFromWords });
  /** The way on screen now, for an answer that arrives later. */
  const shownWay = useRef<Way>(way);
  /** The form at the click on "Write the rule". */
  const formAtAsk = useRef<RuleForm | null>(null);
  const [saving, setSaving] = useState(false);
  const askHelp =
    rule?.approval === 'ask'
      ? `${rule.approvers.join(', ')} can approve. Without an approval, nothing changes.`
      : 'Zernio asks the person whose Zernio account Madison uses. You see who that is before you turn the rule on. Without an answer in a day, nothing changes.';
  const optionsOf = (customerId: string) => accounts.find((one) => one.customerId === customerId)?.options;

  /** A saved rule keeps its kind: a rule that only alerts never becomes one that changes ads, nor the other way. */
  const actionsOf = ({ customerId, level }: { customerId: string; level: string }): RuleAction[] => {
    if (!canChangeAds) return [ALERT_ONLY];
    const changes = optionsOf(customerId)?.levels.find((one) => one.level === level)?.changes ?? [];
    return rule ? (alertsOnly ? [ALERT_ONLY] : changes) : [ALERT_ONLY, ...changes];
  };

  /**
   * The level and the account decide what a condition can hold and what a rule can change. Both stay as they are when the person picks
   * another one: the field that does not fit says so at the save, and nothing about the rule changes by itself.
   */
  const pick = ({
    setValue,
    values,
    edit,
  }: {
    setValue: FormViewSetValue<RuleForm>;
    values: RuleForm;
    edit: { customerId?: string; level?: string };
  }) => {
    const customerId = edit.customerId ?? values.customerId;
    // Why the words made no rule was for the ad account before.
    if (customerId !== values.customerId) write.reset();
    const options = optionsOf(customerId);
    const wanted = edit.level ?? values.level;
    const level = options?.levels.some((one) => one.level === wanted) ? wanted : (options?.levels[0]?.level ?? wanted);
    setValue('customerId', customerId);
    setValue('level', level);
    // Ids of another ad account match nothing, and an ad set or an ad is not chosen on a rule of a higher level.
    if (customerId !== values.customerId) setValue('scope', { ...NO_SCOPE });
    else if (level !== values.level)
      setValue('scope', {
        ...values.scope,
        adSetIds: level === 'adset' || level === 'ad' ? values.scope.adSetIds : [],
        adIds: level === 'ad' ? values.scope.adIds : [],
      });
  };

  /** The choice that nobody approves takes a second confirmation, each time a person picks it. */
  const pickApproval = (approval: string, setValue: FormViewSetValue<RuleForm>) => {
    if (approval === 'automatic') setPickAutomatic({ pick: () => setValue('approval', 'automatic') });
    else setValue('approval', 'ask');
  };

  const pickerField = ({
    name,
    label,
    choices,
    disabled,
  }: {
    name: 'customerId' | 'level';
    label: string;
    choices: (values: RuleForm) => FilterOption[];
    disabled?: boolean;
  }): FormViewField<RuleForm> => ({
    type: 'custom',
    name,
    label,
    half: true,
    required: true,
    disabled,
    validate: (values) =>
      rule || choices(values).some(({ value }) => value === values[name]) ? null : 'This is not available here. Pick another.',
    render: ({ id, values, setValue, disabled: off }) => (
      <SelectField
        id={id}
        aria-label={label}
        value={values[name]}
        options={choices(values)}
        disabled={off}
        onValueChange={(value) => pick({ setValue, values, edit: { [name]: value } })}
      />
    ),
  });

  const initial = initialForm({ rule, proposal, account: accounts[0] });
  const start = written?.form ?? initial;
  const every = [...new Set([start.every, ...accounts.flatMap(({ options }) => options.every)])].filter(
    (value) => value && value !== AT_TIMES,
  );

  const pickWay = (next: Way) => {
    // While a save runs its form stays on screen: an error of the save belongs to a field of it.
    if (next === way || saving) return;
    shownWay.current = next;
    setFocusFirst(false);
    setWay(next);
  };
  const mayReplace = async ({ values, since }: { values: RuleForm; since: RuleForm }) =>
    !ruleChanged({ values, start: since }) ||
    confirm({
      title: 'Replace the rule in the form?',
      description: 'You changed it. Madison writes a new one over it.',
      confirmLabel: 'Replace it',
      cancelLabel: 'Keep it',
    });
  const askForRule = async (values: RuleForm) => {
    if (!(await mayReplace({ values, since: start }))) return;
    formAtAsk.current = values;
    write.mutate(
      { customerId: values.customerId, text: values.words.trim() },
      {
        // The person went on by hand: a rule that arrives now would change the form under their hands.
        onSuccess: ({ draft }) => {
          if (draft && shownWay.current === 'form') write.reset();
        },
      },
    );
  };
  /** Puts the rule that arrived into the form. The person may have changed the form while Madison wrote, and come back. */
  const takeRule = async ({ values, setValue }: { values: RuleForm; setValue: FormViewSetValue<RuleForm> }) => {
    const answer = write.data;
    if (!answer?.draft) return;
    const replace = await mayReplace({ values, since: formAtAsk.current ?? start });
    write.reset();
    if (!replace) return;
    const account = accounts.find(({ customerId }) => customerId === values.customerId) ?? accounts[0];
    const form = writtenForm({ draft: answer.draft, words: values.words, account });
    setAll(setValue, form);
    setWritten({ form, why: answer.why });
    setFocusFirst(true);
    shownWay.current = 'form';
    setWay('form');
  };
  const ownersRule = Boolean(write.data?.draft?.change) && !canChangeAds;
  /** Why the last words made no rule. A rule that changes ads is only for an owner, so a member reads that and keeps their words. */
  const noRule =
    write.error?.message ?? write.data?.problem ?? (ownersRule ? `${OWNER_CHANGES_ADS} Ask for a rule that only sends an alert.` : null);

  const accountField = pickerField({
    name: 'customerId',
    label: 'Ad account',
    choices: () => accountOptions(accounts),
    disabled: rule !== null || (way === 'words' && write.isPending),
  });
  const needs = describe?.needs ?? null;
  const wordFields: Array<FormViewField<RuleForm> | false> = needs
    ? [{ type: 'custom', render: () => <p className="text-sm">{needs.text}</p> }]
    : [
        accounts.length > 1 && accountField,
        {
          type: 'textarea',
          name: 'words',
          label: 'The rule, in your words',
          markRequired: true,
          placeholder: WORDS_EXAMPLE,
          maxLength: RULE_WORDS_MAX,
          rows: 8,
          grows: true,
          autoFocus: focusFirst,
          disabled: write.isPending,
        },
        noRule !== null && {
          type: 'custom',
          render: () => (
            <p role="alert" className="text-sm text-danger">
              {noRule}
            </p>
          ),
        },
      ];
  /** The main button of the words: they make the rule in the form, and only the form saves it. */
  const wordsButton = ({ values, setValue }: { values: RuleForm; setValue: FormViewSetValue<RuleForm> }) =>
    needs ? (
      needs.action && (
        <OpenLogin
          action={needs.action}
          mayLeave={async () =>
            (values.words.trim() === '' && !ruleChanged({ values, start: initial })) ||
            confirm({
              title: 'Discard changes?',
              description: 'Your edits to this form will be lost.',
              confirmLabel: 'Discard',
              cancelLabel: 'Keep editing',
            })
          }
        />
      )
    ) : (
      <WriteRule
        ready={values.words.trim() !== ''}
        writing={write.isPending}
        arrived={(!ownersRule && write.data?.draft) || null}
        onWrite={() => void askForRule(values)}
        onArrive={() => void takeRule({ values, setValue })}
      />
    );

  const ruleFields: Array<FormViewField<RuleForm> | false> = [
    {
      type: 'text',
      name: 'name',
      label: 'Name',
      required: true,
      maxLength: RULE_NAME_MAX,
      autoFocus: focusFirst,
      placeholder: 'Spend too high',
    },
    accountField,
    pickerField({
      name: 'level',
      label: 'Watch',
      choices: (values) => (optionsOf(values.customerId)?.levels ?? []).map(({ level }) => ({ value: level, label: levelLabel(level) })),
      // A check of Madison reads the id of the object by its level: another level would hand it ids of the wrong kind.
      disabled: rule?.madison === true,
    }),
    {
      type: 'custom',
      name: 'filters',
      label: 'Only the ones where',
      validate: (values) => filtersProblem(values, optionsOf(values.customerId)),
      render: ({ values, setValue, disabled }) => (
        <FiltersField
          value={values.filters}
          onChange={(filters) => setValue('filters', filters)}
          options={optionsOf(values.customerId)}
          level={values.level}
          disabled={disabled}
        />
      ),
    },
    builder && {
      type: 'custom',
      // No label: each choice in it has its own.
      name: 'scope',
      render: ({ values, setValue, disabled }) => (
        <ScopeField
          value={values.scope}
          onChange={(scope) => setValue('scope', scope)}
          customerId={values.customerId}
          level={values.level}
          disabled={disabled}
        />
      ),
    },
    {
      type: 'custom',
      name: 'conditions',
      label: 'Conditions',
      required: true,
      validate: (values) => conditionsProblem({ values, accounts }),
      render: ({ values, setValue, disabled }) => (
        <ConditionsField
          match={values.match}
          value={values.conditions}
          onChange={({ match, conditions }) => {
            if (match !== values.match) setValue('match', match);
            setValue('conditions', conditions);
          }}
          options={optionsOf(values.customerId)}
          level={values.level}
          disabled={disabled}
        />
      ),
    },
    {
      type: 'select',
      name: 'every',
      half: true,
      label: 'Check',
      required: true,
      options: [...every.map((value) => ({ value, label: everyLabel(value) })), { value: AT_TIMES, label: 'At a set time' }],
    },
    {
      type: 'multi-select',
      name: 'days',
      half: true,
      label: 'On these days',
      required: true,
      hidden: (values) => !atTimes(values),
      options: DAY_OPTIONS,
      placeholder: 'Pick days',
      validate: (days) => (days.length === 0 ? 'Pick at least one day.' : null),
    },
    {
      type: 'text',
      name: 'at',
      half: true,
      label: 'At (ad account time)',
      required: true,
      hidden: (values) => !atTimes(values),
      placeholder: '06:00',
      maxLength: 5,
      validate: (at) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(at) ? null : 'Write the time as 06:00.'),
    },
    {
      type: 'number',
      name: 'confirmChecks',
      half: true,
      label: 'Checks in a row before it acts',
      required: true,
      min: 1,
      max: 5,
      step: 1,
    },
    builder && {
      type: 'custom',
      name: 'quietHours',
      label: 'Quiet hours (ad account time)',
      validate: ({ quietHours }) =>
        !quietHours
          ? null
          : !quietHours.from || !quietHours.to
            ? 'Pick both times.'
            : quietHours.from === quietHours.to
              ? 'Pick two different times.'
              : null,
      render: ({ values, setValue, disabled }) => (
        <QuietHoursField value={values.quietHours} onChange={(quietHours) => setValue('quietHours', quietHours)} disabled={disabled} />
      ),
    },
    !alertsOnly && {
      type: 'custom',
      name: 'action',
      half: true,
      label: 'When the conditions are true',
      required: true,
      group: 'What it does',
      help: canChangeAds ? undefined : OWNER_CHANGES_ADS,
      validate: (values) =>
        actionsOf(values).includes(values.action)
          ? null
          : canChangeAds
            ? 'This level does not have this change. Pick another change or another level.'
            : OWNER_CHANGES_ADS,
      render: ({ id, values, setValue, disabled }) => (
        <SelectField
          id={id}
          aria-label="When the conditions are true"
          value={values.action}
          disabled={disabled}
          onValueChange={(action) => setValue('action', action as RuleAction)}
          options={withCurrent(actionsOf(values), values.action).map((value) => ({
            value,
            label: value === ALERT_ONLY ? 'Only send an alert' : changeLabel(value),
          }))}
        />
      ),
    },
    {
      type: 'select',
      name: 'target',
      half: true,
      label: 'Bid target',
      required: true,
      hidden: ({ action }) => !isTargetChange(action),
      options: TARGET_OPTIONS,
    },
    {
      type: 'select',
      name: 'direction',
      half: true,
      label: 'Direction',
      required: true,
      hidden: ({ action }) => !isPercentChange(action),
      options: DIRECTION_OPTIONS,
    },
    {
      type: 'number',
      name: 'percent',
      half: true,
      label: 'By how many percent',
      required: true,
      hidden: ({ action }) => !isPercentChange(action),
      min: 1,
      max: MAX_RAISE_PERCENT,
      step: 1,
      validate: (percent, { direction }) =>
        direction === 'decrease' && percent !== null && percent > MAX_LOWER_PERCENT ? `At most ${MAX_LOWER_PERCENT}.` : null,
    },
    {
      type: 'number',
      name: 'limit',
      half: true,
      label: 'Stop at this amount',
      required: true,
      hidden: ({ action }) => !isPercentChange(action),
      min: 0,
      validate: positive,
      help: ({ action, target, direction }) =>
        `The rule never goes ${direction === 'increase' ? 'above' : 'below'} it. It counts for each one that the rule changes, not for all together.${isTargetChange(action) && target === 'roas' ? ` ${ROAS_HELP}` : ''}`,
    },
    {
      type: 'number',
      name: 'amount',
      half: true,
      label: 'New amount',
      required: true,
      hidden: ({ action }) => !isExactChange(action),
      min: 0,
      validate: positive,
      help: ({ action, target }) => (isTargetChange(action) && target === 'roas' ? ROAS_HELP : undefined),
    },
    {
      type: 'custom',
      name: 'approval',
      half: true,
      label: 'Before each change',
      required: true,
      hidden: ({ action }) => action === ALERT_ONLY,
      help: ({ approval }) => (approval === 'automatic' ? 'Nobody approves the changes of this rule.' : askHelp),
      render: ({ id, values, setValue, disabled }) => (
        <SelectField
          id={id}
          aria-label="Before each change"
          value={values.approval}
          options={APPROVAL_OPTIONS}
          disabled={disabled}
          onValueChange={(approval) => {
            if (approval !== values.approval) pickApproval(approval, setValue);
          }}
        />
      ),
    },
    {
      type: 'number',
      name: 'maxChangesPerDay',
      half: true,
      label: 'Changes a day at most, all together',
      required: true,
      hidden: ({ action }) => action === ALERT_ONLY,
      min: 1,
      max: MAX_CHANGES_PER_DAY,
      step: 1,
    },
    {
      type: 'number',
      name: 'maxChangesPerObject',
      half: true,
      label: 'Changes of each one at most, ever',
      hidden: ({ action }) => action === ALERT_ONLY,
      min: 1,
      max: MAX_CHANGES_PER_DAY,
      step: 1,
      placeholder: 'No limit',
    },
    {
      type: 'select',
      name: 'cooldown',
      half: true,
      label: 'Wait before it changes the same one again',
      required: true,
      hidden: ({ action }) => action === ALERT_ONLY,
      options: withCurrent(COOLDOWNS, start.cooldown).map((value) => ({ value, label: durationLabel(value) })),
      validate: (cooldown, { every: check }) =>
        check && check !== AT_TIMES && minutesOf(cooldown) < minutesOf(check)
          ? 'Wait at least as long as the time between two checks.'
          : null,
    },
    rule === null && {
      type: 'switch',
      name: 'active',
      label: 'Turn on after saving',
      hidden: ({ action }) => action !== ALERT_ONLY,
    },
    builder && {
      type: 'custom',
      // No label: the group names it, and a preview is not a field to fill in.
      group: 'How the rule reads',
      render: ({ values }) => <DraftPreview values={values} accounts={accounts} name={values.name || 'New rule'} />,
    },
  ];

  const save = async (values: RuleForm) => {
    let saved: UserRule;
    try {
      const draft = draftOf(values);
      saved = await (rule ? updateRule({ rule, draft }) : createRule({ requestId, active: values.active && draft.change === null, draft }));
    } catch (error) {
      void refresh();
      const fieldErrors = error instanceof RuleSaveError ? fieldErrorOf(error) : null;
      if (fieldErrors) return { fieldErrors };
      throw error;
    }
    await refresh();
    onSaved?.(saved);
    if (!saved.active && (!rule || values.action !== ALERT_ONLY))
      return { toast: 'Rule saved, paused. Use its switch on the Rules page to turn it on.' };
  };

  return (
    <>
      <FormView<RuleForm>
        as="sheet"
        size="xl"
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        title={rule ? 'Edit rule' : 'New rule'}
        description={
          rule?.madison
            ? 'Madison made this rule. Its checks follow your changes.'
            : alertsOnly
              ? 'This rule only sends alerts. Madison reads them every hour.'
              : undefined
        }
        initialValues={initial}
        intro={
          describe ? (
            <div className="flex flex-col gap-3">
              <SubNav variant="choice" aria-label="How to make the rule" items={WAYS} value={way} onChange={pickWay} />
              {way === 'form' && written ? <p className="text-sm">{written.why}</p> : null}
            </div>
          ) : undefined
        }
        fields={way === 'words' ? wordFields : ruleFields}
        readOnly={way === 'words'}
        primaryAction={wordsButton}
        cancelLabel="Cancel"
        onSubmit={async (values) => {
          setSaving(true);
          try {
            return await save(values);
          } finally {
            setSaving(false);
          }
        }}
        submitLabel={rule ? 'Save' : 'Create rule'}
        requireChanges={rule !== null}
        successToast={rule ? 'Rule saved' : 'Rule created'}
        confirmDiscard
      />
      <ConfirmDialog
        open={pickAutomatic !== null}
        onOpenChange={(open) => {
          if (!open) setPickAutomatic(null);
        }}
        title="Change ads without asking?"
        confirmLabel="Yes, change ads automatically"
        cancelLabel="Keep asking me"
        description="Nobody approves the changes of this rule. It acts on your live ads, within the limits you set here. You can pause it, or stop all automatic rules, on the Rules page."
        onConfirm={() => {
          pickAutomatic?.pick();
          setPickAutomatic(null);
        }}
      />
    </>
  );
}

/** The rule as the form holds it now, drawn as the Rules page draws a saved rule. It follows every change of a field. */
function DraftPreview({ values, accounts, name }: { values: RuleForm; accounts: readonly RuleAccount[]; name: string }) {
  const { currency } = useAccountFacts(values.customerId);
  const platform = accounts.find((one) => one.customerId === values.customerId)?.platform;
  if (!platform) return null;
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card" data-testid="rule-preview">
      <RuleDiagram
        diagram={withCurrency(diagramOfDraft(draftOf(values)), currency)}
        platform={platform}
        timeZone={browserTimeZone()}
        name={name}
      />
    </div>
  );
}
