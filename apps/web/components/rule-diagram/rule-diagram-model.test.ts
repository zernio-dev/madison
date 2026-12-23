import { describe, expect, it } from 'vitest';
import { diagramOf, withCurrency, type DiagramSource } from '@madison/core/madison/user-rules/rule-diagram';
import { changeSentence, depthOf, diagramSteps, ruleSummary, stepSpeech } from './rule-diagram-model';

const BODY: DiagramSource = {
  status: 'active',
  trigger: { type: 'schedule', every: '1h' },
  subjects: { each: 'campaign' },
  conditions: { all: [{ metric: 'spend', window: 'last_3d', op: '>', value: 100 }] },
  steps: [{ type: 'notify.send' }],
};
const steps = (body: Partial<DiagramSource> = {}) =>
  diagramSteps({ diagram: diagramOf({ ...BODY, ...body }), platform: 'google', timeZone: 'UTC' });
const ids = (body?: Partial<DiagramSource>) => steps(body).map(({ id }) => id);
const speech = (body?: Partial<DiagramSource>) => steps(body).map(stepSpeech);

describe('diagramSteps', () => {
  it('draws a rule that only alerts as Trigger, Applies to, If and a notification, and says that it never changes ads', () => {
    expect(speech()).toEqual([
      'Trigger: Every hour.',
      'Applies to: Campaigns in the whole ad account.',
      'If: Over the last 3 days, spend is above 100.',
      'Send a notification: Sends an alert. Never changes your ads.',
    ]);
  });

  it('adds the approval, the change and its limits from the first check to the last step', () => {
    const body = {
      steps: [
        { type: 'approval.request', to: ['a@example.com', 'b@example.com'], expiresIn: '6h' },
        { type: 'ads.change_budget', by: '-20%', min: 10 },
        { type: 'notify.send' },
      ],
      limits: { cooldown: '2d', maxChangesPerDay: 1, maxChangesPerObject: 3 },
    };
    expect(ids(body)).toEqual(['trigger', 'about', 'if', 'approval', 'change', 'alert']);
    expect(speech(body).slice(3, 5)).toEqual([
      'Ask for approval: Asks a@example.com, b@example.com. Waits up to 6 hours.',
      'Change: Lowers the daily budget by 20%, stopping at 10. At most 1 change a day. At most 3 changes of each one in all. 2 days before the same one changes again.',
    ]);
    expect(steps(body)[4].lines.some(({ tone }) => tone === 'warning')).toBe(false);
  });

  it('marks a change that nobody approves, in words and with a warning tone', () => {
    const [change] = steps({ steps: [{ type: 'ads.pause' }] }).filter(({ id }) => id === 'change');
    expect(change.lines[0]).toEqual({ text: 'Pauses what matches' });
    expect(change.lines[1]).toEqual({ text: 'Changes ads without asking', tone: 'warning' });
    expect(ids({ steps: [{ type: 'ads.pause' }] })).not.toContain('approval');
  });

  it('draws a step it does not know by its name, and a rule with no step as a box that says so', () => {
    expect(speech({ steps: [{ type: 'ads.reallocate_budget', amount: 5 }] })[3]).toBe(
      'Change: Moves daily budget between what matches. Changes ads without asking.',
    );
    expect(speech({ steps: [{ type: 'ads.boost_post' }] })[3]).toBe(
      'Change: Boosts the post, which spends money. Changes ads without asking.',
    );
    expect(speech({ steps: [] })[3]).toBe('No action: This rule has no step that does anything.');
  });

  it('reads the schedule at set times, dates, quiet hours, confirm checks and a rule that is off', () => {
    const [trigger] = steps({
      status: 'paused',
      alert: { confirmChecks: 3 },
      trigger: {
        type: 'schedule',
        times: [{ days: ['mon', 'fri'], at: '06:00' }],
        startsAt: '2026-12-01T00:00:00.000Z',
        quietHours: { from: '22:00', to: '06:00' },
      },
    });
    expect(trigger.lines.map(({ text }) => text)).toEqual([
      'On Monday and Friday at 06:00',
      expect.stringMatching(/^From .*2026/),
      'Quiet from 22:00 to 06:00',
      'Acts after 3 checks in a row',
      'Turned off',
    ]);
  });

  it('has a line for each set time, and one for a schedule it cannot read', () => {
    const trigger = (body: Partial<DiagramSource>) => steps(body)[0].lines.map(({ text }) => text);
    expect(
      trigger({
        trigger: {
          type: 'schedule',
          times: [
            { days: ['mon'], at: '09:00' },
            { days: ['fri'], at: '18:00' },
          ],
        },
      }),
    ).toEqual(['On Monday at 09:00', 'On Friday at 18:00']);
    expect(trigger({ trigger: { type: 'schedule', every: '3600s' } })).toEqual(['Runs on a schedule that this page does not show']);
  });

  it('leaves out a date it cannot read instead of failing', () => {
    expect(
      steps({ trigger: { type: 'schedule', every: '1h', startsAt: 'soon', endsAt: 'never' } })[0].lines.map(({ text }) => text),
    ).toEqual(['Every hour']);
  });

  it("keeps a condition it cannot read, in Zernio's own words, so that a rule never looks broader than it is", () => {
    const odd = { metric: 'spend', window: 'today', op: '>', value: 'a lot' };
    const spend = { metric: 'spend', window: 'today', op: '>', value: 5 };
    const lines = (conditions: unknown) => steps({ conditions })[2].lines.map(({ text }) => text);
    expect(lines({ all: [spend, odd] })).toEqual(['Today, spend is above 5', 'and spend > a lot, window today']);
    expect(lines({ all: [spend, { any: [odd, 7] }] })).toEqual(['Today, spend is above 5', 'and (spend > a lot, window today or 7)']);
    expect(lines('nonsense')).toEqual(['nonsense']);
  });

  it('reads a rank, a usual value and days a person wrote', () => {
    const lines = (conditions: unknown) => steps({ conditions })[2].lines.map(({ text }) => text);
    expect(
      lines({
        all: [
          { metric: 'spend', window: 'last_7d', op: 'top', value: 3 },
          { metric: 'impressions', window: 'last_7d', op: '>=', value: 50, of: 'usual' },
          { metric: 'cpc', window: 'yesterday', op: '>', value: 1.5, compareTo: '14_to_8_days_ago' },
        ],
      }),
    ).toEqual([
      'Over the last 7 days, spend is in the top 3',
      'and over the last 7 days, usual impressions are at least 50',
      'and yesterday, CPC is above 1.5× its value 14 to 8 days ago',
    ]);
  });

  it('says a group inside in brackets, and a group of one without', () => {
    const spend = { metric: 'spend', window: 'today', op: '>', value: 5 };
    const cpc = { metric: 'cpc', window: 'today', op: '>', value: 2 };
    const ctr = { metric: 'ctr', window: 'today', op: '<', value: 1 };
    const conditions = { all: [spend, { any: [cpc, { all: [ctr, spend] }] }, { any: [ctr] }] };
    expect(steps({ conditions })[2].lines.map(({ text }) => text)).toEqual([
      'Today, spend is above 5',
      'and (today, CPC is above 2 or (today, CTR % is below 1 and today, spend is above 5))',
      'and today, CTR % is below 1',
    ]);
    expect(depthOf(steps({ conditions }))).toBe(3);
    expect(depthOf(steps())).toBe(0);
    // The list keeps the groups in brackets on one line.
    expect(ruleSummary(diagramOf({ ...BODY, conditions: { all: [spend, { any: [cpc, ctr] }] } }))).toBe(
      'Today, spend is above 5 · and (today, CPC is above 2 or today, CTR % is below 1)',
    );
  });

  it('says how many filters it cannot read, and words the ones it can', () => {
    const about = (filters: unknown[]) => steps({ subjects: { each: 'campaign', filters } })[1].lines.map(({ text }) => text);
    expect(
      about([
        { field: 'days_since_budget_change', op: '>=', value: '14' },
        { field: 'goal', op: 'in', values: ['LEADS', 'SALES'] },
        { op: 'equals' },
      ]),
    ).toEqual([
      'Campaigns in the whole ad account',
      'Only campaigns whose budget changed 14+ days ago',
      'Only campaigns whose goal is one of LEADS, SALES',
      '1 filter that this page cannot show. Open the rule in Zernio.',
    ]);
  });

  it('says when the rule judges its objects in groups', () => {
    expect(steps({ subjects: { each: 'campaign', groups: [{}, {}] } })[1].lines.map(({ text }) => text)).toContain('Judged in 2 groups');
  });

  it('says how long a rule that only alerts waits before it alerts about the same one again', () => {
    expect(
      steps({ limits: { cooldown: '6h' } })
        .at(-1)
        ?.lines.map(({ text }) => text),
    ).toEqual(['Sends an alert', 'Never changes your ads', 'Waits 6 hours before it alerts about the same one again']);
  });

  it('says nothing of a wait when there is none', () => {
    for (const cooldown of ['0m', '0h', '0'])
      expect(
        steps({ limits: { cooldown } })
          .at(-1)
          ?.lines.map(({ text }) => text),
      ).toEqual(['Sends an alert', 'Never changes your ads']);
    const change = steps({ steps: [{ type: 'ads.pause' }], limits: { cooldown: '0m', maxChangesPerDay: 1 } });
    expect(change.flatMap(({ lines }) => lines.map(({ text }) => text)).join('. ')).not.toMatch(/0 minutes/);
  });

  it('names the picked campaigns and the filters', () => {
    const [, about] = steps({
      subjects: { each: 'adset', campaignIds: ['1', '2'], filters: [{ field: 'name', op: 'contains', value: 'Brand' }] },
    });
    expect(about.lines.map(({ text }) => text)).toEqual(['Ad sets in 2 picked campaigns', 'Only ad sets whose name contains Brand']);
    expect(about.platform).toBe('google');
  });

  it('puts "and" or "or" before each condition after the first, and the open and critical conditions under their own line', () => {
    const lines = (body: Partial<DiagramSource>) => steps(body)[2].lines.map(({ text }) => text);
    const spend = { metric: 'spend', window: 'today', op: '>', value: 5 };
    const cpc = { metric: 'cpc', window: 'yesterday', op: '>=', value: 2, compareTo: 'usual' };
    expect(lines({ conditions: { any: [spend, { all: [cpc, spend] }] } })).toEqual([
      'Today, spend is above 5',
      'or (yesterday, CPC is at least 2× its usual and today, spend is above 5)',
    ]);
    expect(lines({ conditions: { all: [spend] }, alert: { hold: { all: [cpc] }, critical: { all: [spend] } } })).toEqual([
      'Today, spend is above 5',
      'It stays open while',
      'Yesterday, CPC is at least 2× its usual',
      'It turns critical when',
      'Today, spend is above 5',
    ]);
    expect(lines({ conditions: { all: [] } })).toEqual(['No condition is set']);
    // A rule without a condition of its own says so, also when its alert has some.
    expect(lines({ conditions: { all: [] }, alert: { hold: { all: [spend] } } })).toEqual([
      'No condition is set',
      'It stays open while',
      'Today, spend is above 5',
    ]);
  });

  it('draws whatever Zernio sends without failing', () => {
    expect(() => steps({ trigger: null, conditions: 'nonsense', alert: 7, limits: [], steps: [{ type: 'x', by: 3 }] })).not.toThrow();
  });
});

describe('changeSentence', () => {
  it('words a change by a percentage, a fixed amount and a target', () => {
    expect(changeSentence({ type: 'ads.change_bid', by: '+10%', stopsAt: 4 })).toBe('Raises the bid cap by 10%, stopping at 4');
    expect(changeSentence({ type: 'ads.set_budget', amount: 50 })).toBe('Sets the daily budget to 50');
    expect(changeSentence({ type: 'ads.set_target', target: 'cpa', amount: 12 })).toBe('Sets the target CPA to 12');
    expect(changeSentence({ type: 'ads.activate' })).toBe('Turns on what matches');
  });

  it("gives a budget, a bid cap and a target CPA the account's currency, and a target ROAS none", () => {
    expect(changeSentence({ type: 'ads.change_budget', by: '+20%', stopsAt: 80 }, 'USD')).toBe(
      'Raises the daily budget by 20%, stopping at 80 USD',
    );
    expect(changeSentence({ type: 'ads.set_bid', amount: 1.5 }, 'EUR')).toBe('Sets the bid cap to 1.50 EUR');
    expect(changeSentence({ type: 'ads.set_target', target: 'cpa', amount: 12 }, 'USD')).toBe('Sets the target CPA to 12 USD');
    expect(changeSentence({ type: 'ads.set_target', target: 'roas', amount: 3 }, 'USD')).toBe('Sets the target ROAS to 3');
  });
});

describe('ruleSummary', () => {
  const summary = (body: Partial<DiagramSource> = {}) => ruleSummary(diagramOf({ ...BODY, ...body }));

  it("writes an amount of money with the account's currency, and a count or a share without", () => {
    const diagram = withCurrency(
      diagramOf({
        ...BODY,
        conditions: {
          all: [
            { metric: 'spend', window: 'last_3d', op: '>', value: 100 },
            { metric: 'cpc', window: 'today', op: '>', value: 2.5 },
            { metric: 'clicks', window: 'today', op: '<', value: 10 },
            { metric: 'cpc', window: 'today', op: '>', value: 2, compareTo: 'usual' },
          ],
        },
      }),
      'USD',
    );
    expect(ruleSummary(diagram)).toBe(
      'Over the last 3 days, spend is above 100 USD · and today, CPC is above 2.50 USD · and today, clicks are below 10 · and today, CPC is above 2× its usual',
    );
  });

  it('says the conditions of the rule on one line', () => {
    expect(summary()).toBe('Over the last 3 days, spend is above 100');
    expect(
      summary({
        conditions: {
          all: [
            { metric: 'spend', window: 'last_3d', op: '>', value: 100 },
            { metric: 'cpc', window: 'today', op: '>', value: 2 },
          ],
        },
      }),
    ).toBe('Over the last 3 days, spend is above 100 · and today, CPC is above 2');
  });

  it("leaves out the hold part, and keeps Zernio's own words for what it cannot read", () => {
    expect(summary({ alert: { confirmChecks: 2, hold: { all: [{ metric: 'spend', window: 'today', op: '>', value: 5 }] } } })).toBe(
      'Over the last 3 days, spend is above 100',
    );
    expect(summary({ conditions: { all: [{ metric: 'spend', window: 'today', op: 'top', value: 'some' }] } })).toBe(
      'spend top some, window today',
    );
  });

  it('says that a rule has no condition', () => {
    expect(summary({ conditions: { all: [] } })).toBe('No condition is set');
  });
});
