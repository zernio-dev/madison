import { describe, expect, it } from 'vitest';

import type { Problem } from '@madison/core/madison';

import { focusRows } from './focus-rows';
import { problemWords } from './problem-words';

/** The alert of a rule as the hourly check saves it. */
const alert = (evidence: Record<string, unknown> = {}, scope: Problem['scope'] = { campaignId: '7', campaignName: 'Bike bags' }) =>
  ({
    id: 'a',
    platform: 'google',
    currency: 'EUR',
    state: 'open',
    severity: 'warn',
    checkKey: 'user-rule',
    headline: 'User rule "11 - (Google) Low return": open alert on Bike bags',
    detail: "A person on your team made this rule. It is not one of Madison's checks. Last reading: roas 8_to_2_days_ago 0.02.",
    firstSeenAt: '2026-12-20T09:00:00.000Z',
    review: null,
    scope,
    evidence: {
      userRule: true,
      ruleName: '11 - (Google) Low return',
      level: 'campaign',
      changes: null,
      objects: 1,
      allInCampaign: true,
      names: 'Bike bags',
      readings: 'roas 8_to_2_days_ago 0.02; spend 8_to_2_days_ago 120.46; conversions last_3d 1',
      comparedTo: '; ; ',
      readOn: '2026-12-22',
      metReadings: 0,
      ...evidence,
    },
  }) as unknown as Problem;
const rowOf = (problem: Problem) => focusRows({ problems: [problem], reports: [] })[0]!;

describe('the words of a rule alert', () => {
  it('says the number that is wrong with its days, then the other numbers and the name of the rule', () => {
    expect(rowOf(alert())).toMatchObject({
      subject: 'Bike bags',
      title: 'ROAS was 0.02 from 14 to 20 Dec',
      why: 'Spend was €120.46 · 1 conversion from 19 to 21 Dec · Rule: 11 - (Google) Low return',
    });
    expect(problemWords(alert()).headline).toBe('Bike bags: ROAS was 0.02 from 14 to 20 Dec');
  });

  it('has nothing of the text for the model and no name of Zernio, in a row and in the details', () => {
    const problem = alert({ changes: 'pause, adjust_budget' });
    const { headline, why, detail } = problemWords(problem);
    for (const words of [headline, why, detail]) expect(words).not.toMatch(/_|A person on your team|Madison's checks|Last reading/);
    expect(detail).toBe(
      'ROAS was 0.02 from 14 to 20 Dec. Spend was €120.46 from 14 to 20 Dec. 1 conversion from 19 to 21 Dec. ' +
        'Rule: 11 - (Google) Low return. The rule can also change ads: pause, adjust budget.',
    );
  });

  it.each([
    ['ctr yesterday 1.25', 'CTR was 1.25% on 21 Dec'],
    ['conversions last_7d 0', '0 conversions from 15 to 21 Dec'],
    ['cpc last_complete_hour 4.6', 'CPC was €4.60 in one hour'],
    ['cpc last_3h 4.6', 'CPC was €4.60 in 3 hours'],
    ['cpc today_so_far 4.6', 'CPC was €4.60 on 22 Dec'],
    ['spend 2_to_2_days_ago 40', 'Spend was €40 on 20 Dec'],
    ['roas last_30d 1.5', 'ROAS was 1.5 from 22 Nov to 21 Dec'],
    ['roas this_month 1.5', 'ROAS was 1.5 in December'],
    ['roas last_month 1.5', 'ROAS was 1.5 in November'],
    ['usual spend today 40; spend today 95', 'Spend was €95 on 22 Dec'],
    ['day_of_month today 5; budget_used today 91', 'Budget used was 91% on 22 Dec'],
  ])('reads %s', (readings, title) => {
    expect(rowOf(alert({ readings, comparedTo: '' })).title).toBe(title);
  });

  it.each([
    ['spend yesterday 2.15', 'usual', 'Spend on 21 Dec was 2.15 × its usual'],
    ['ctr yesterday 0.45', 'previous_period', 'CTR on 21 Dec was 0.45 × the days before'],
    ['clicks last_3d 0.4', 'campaign', 'Clicks from 19 to 21 Dec were 0.4 × its campaign'],
    ['cpc last_3h 3.2', 'usual_deviation', 'CPC in 3 hours was 3.2 usual deviations from its usual'],
    ['cpa yesterday 1.6', '14_to_8_days_ago', 'CPA on 21 Dec was 1.6 × its value from 8 to 14 Dec'],
    ['spend last_3d 2', 'last_30d', 'Spend per day from 19 to 21 Dec was 2 × its value from 22 Nov to 21 Dec'],
    ['result:new_sales last_7d 2', 'usual', 'New sales from 15 to 21 Dec 2 × its usual'],
  ])('gives no unit to the multiple of %s', (readings, comparedTo, title) => {
    expect(rowOf(alert({ readings, comparedTo })).title).toBe(title);
  });

  it('names no day for the last hours: just after midnight they are of the day before', () => {
    // Read at 00:10 on 22 Dec: the newest hour that Zernio has settled ended at 23:00 on 21 Dec.
    const midnight = alert({ readings: 'cpc last_complete_hour 4.6; clicks last_3h 12', comparedTo: '; ', readOn: '2026-12-22' });
    const { headline, why, detail } = problemWords(midnight);
    expect(headline).toBe('Bike bags: CPC was €4.60 in one hour');
    for (const words of [headline, why, detail]) expect(words).not.toMatch(/Dec|today|yesterday/);
  });

  it('says only the number of an alert that was saved before the comparison was kept', () => {
    const old = { comparedTo: undefined, readOn: undefined, metReadings: undefined };
    expect(rowOf(alert(old))).toMatchObject({
      title: 'ROAS 0.02 from 8 to 2 days ago',
      why: 'Spend 120.46 · Conversions 1 over the last 3 days · Rule: 11 - (Google) Low return',
    });
    expect(rowOf(alert({ ...old, readings: 'spend yesterday 2.15' })).title).toBe('Spend 2.15 yesterday');
  });

  it('leads with a condition that held, and says a number that two conditions read once', () => {
    expect(rowOf(alert({ readings: 'cpa last_7d 60; roas last_7d 5', comparedTo: '; ', metReadings: 1 }))).toMatchObject({
      title: 'CPA was €60 from 15 to 21 Dec',
      why: 'ROAS was 5 · Rule: 11 - (Google) Low return',
    });
    // The condition that held reads what is usual: it still comes before one that did not.
    expect(rowOf(alert({ readings: 'usual spend today 40; spend today 95', comparedTo: '; ', metReadings: 1 })).title).toBe(
      'Usual spend was €40 on 22 Dec',
    );
    const twice = alert({ readings: 'roas last_7d 0.42; roas last_7d 0.42', comparedTo: '; ', metReadings: 2 });
    expect(rowOf(twice).why).toBe('Rule: 11 - (Google) Low return');
    expect(problemWords(twice).detail).toBe('ROAS was 0.42 from 15 to 21 Dec. Rule: 11 - (Google) Low return.');
  });

  it('names a result of the customer without its prefix and with no unit', () => {
    expect(rowOf(alert({ readings: 'result:new_sales last_7d 5', comparedTo: '' })).title).toBe('New sales 5 from 15 to 21 Dec');
  });

  it('puts the reason of a fix in the same words', () => {
    const review = { verdict: 'real', stands: true, proposedFix: { action: 'Lower the budget', target: 'Bike bags', rationale: '' } };
    expect(rowOf({ ...alert(), review } as unknown as Problem)).toMatchObject({
      title: 'Lower the budget',
      why: 'ROAS was 0.02 from 14 to 20 Dec',
    });
  });

  it('names what a rule on ads matched, and how many more', () => {
    const many = { level: 'ad', objects: 60, names: 'Ad 0; Ad 1; Ad 2; Ad 3; Ad 4', readings: null };
    expect(rowOf(alert(many))).toMatchObject({
      title: '60 ads match the rule "11 - (Google) Low return"',
      why: 'Ad 0, Ad 1, Ad 2, Ad 3, Ad 4 and 55 more',
    });
    expect(rowOf(alert({ level: 'ad', names: 'Shoes; blue', readings: 'ctr last_7d 0.1', comparedTo: '' })).title).toBe(
      'Shoes; blue: CTR was 0.1% from 15 to 21 Dec',
    );
    expect(rowOf(alert({ ...many, objects: 2, names: 'Shoes; blue; Bags' })).why).toBe('Shoes, blue, Bags');
  });

  it('still says the rule when there is no reading, or one in another form', () => {
    for (const readings of [null, 'something new'])
      expect(rowOf(alert({ readings }))).toMatchObject({ title: 'Alert of the rule "11 - (Google) Low return"', why: '' });
    expect(problemWords(alert({ readings: 'some_thing new' })).detail).toContain('some thing new');
  });

  it('leaves the words of every check of Madison as they are', () => {
    const check = { ...alert(), checkKey: 'cpc-drift', headline: 'Bike bags paid €4 a click', detail: '€90 on 22 clicks.' } as Problem;
    expect(rowOf(check)).toMatchObject({ title: 'Paid €4 a click', why: '€90 on 22 clicks.' });
  });
});
