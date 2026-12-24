import { describe, expect, it } from 'vitest';
import type { AdChangeDiffEntry } from '@/components/ads/changes/types';
import { changeFields, fieldSummary, formatMoney, keywordSyntax, type FieldContext } from '../change-fields';

const set = (field: string, after: unknown): AdChangeDiffEntry => ({ field, before: null, after, beforeAvailable: false });
const edit = (field: string, before: unknown, after: unknown): AdChangeDiffEntry => ({ field, before, after, beforeAvailable: true });

const google: FieldContext = { platform: 'google', currency: 'EUR', creates: false };
const meta: FieldContext = { platform: 'facebook', currency: 'USD', creates: false };

const read = (diff: AdChangeDiffEntry[], context: FieldContext = google) => changeFields({ diff, context });
/** Each value as "Label: before → after", the form staff read. */
const lines = (diff: AdChangeDiffEntry[], context: FieldContext = google) => read(diff, context).fields.map(fieldSummary);

describe('budgets', () => {
  it('reads amount and type as one line in the account currency, with how far it moves', () => {
    expect(read([edit('budget.amount', 40, 60)], { ...google, budgetType: 'daily' }).fields).toEqual([
      { kind: 'value', key: 'budget.amount', label: 'Budget', before: '€40.00 a day', after: '€60.00 a day', beforeUnknown: false, move: '+50%' },
    ]);
    expect(lines([edit('budget.amount', 100, 80), edit('budget.type', 'daily', 'lifetime')], meta)).toEqual(['Budget: $100.00 a day → $80.00 for its lifetime']);
  });

  it('gives no percentage between a daily and a lifetime budget, and says when the old one is not known', () => {
    expect(read([edit('budget.amount', 10, 300), edit('budget.type', 'daily', 'lifetime')]).fields[0]).not.toHaveProperty('move');
    expect(read([set('budget.amount', 16), set('budget.type', 'daily')]).fields).toEqual([
      { kind: 'value', key: 'budget.amount', label: 'Budget', before: null, after: '€16.00 a day', beforeUnknown: true },
    ]);
  });

  it('never guesses the period of an edited budget it does not know', () => {
    expect(lines([edit('budget.amount', 40, 60)])).toEqual(['Budget: €40.00 → €60.00']);
  });

  it('shows money without a known currency as a bare number', () => {
    expect([formatMoney(1250.5, 'USD'), formatMoney(1250.5, null)]).toEqual(['$1,250.50', '1,250.5']);
  });
});

describe('bids', () => {
  it('names a Google strategy and its target as Google does', () => {
    expect(lines([edit('bidStrategy', 'LOWEST_COST_WITHOUT_CAP', 'LOWEST_COST_WITH_MIN_ROAS'), edit('roasAverageFloor', null, 1.2)])).toEqual([
      'Bid strategy: Maximize conversions → Maximize conversion value', 'Target ROAS: Not set → 120%',
    ]);
    expect(lines([set('bidStrategy', 'COST_CAP'), set('bidAmount', 38.5)])).toEqual(['Bid strategy: Maximize conversions with a target CPA', 'Target CPA: €38.50']);
    expect(lines([set('bidStrategy', 'LOWEST_COST_WITH_BID_CAP'), set('bidAmount', 2)])).toEqual(['Bid strategy: Maximize clicks', 'Max CPC limit: €2.00']);
  });

  it('names the same strategies as Meta does on Meta', () => {
    expect(lines([set('bidStrategy', 'LOWEST_COST_WITH_MIN_ROAS'), set('roasAverageFloor', 1.2)], meta)).toEqual(['Bid strategy: ROAS goal', 'ROAS goal: 1.2×']);
    expect(lines([set('bidStrategy', 'COST_CAP'), set('bidAmount', 20)], meta)).toEqual(['Bid strategy: Cost per result goal', 'Cost per result goal: $20.00']);
  });

  it('converts micros, percentages and bid adjustments', () => {
    expect(lines([set('cpcBidMicros', 1_800_000), set('targetImpressionShare.percent', 65), set('targetImpressionShare.maxCpc', 3), set('bidModifier', 1.2)])).toEqual([
      'CPC bid: €1.80', 'Target impression share: 65%', 'Impression share, max CPC: €3.00', 'Bid modifier: +20%',
    ]);
    expect(lines([set('bidModifier', 0.7)])).toEqual(['Bid modifier: −30%']);
    expect(lines([set('bidModifier', 0)])).toEqual(['Bid modifier: Off']);
  });

  it('keeps the amount of the old strategy apart from the new one, which means something else', () => {
    const { fields } = read([edit('bidStrategy', 'COST_CAP', 'LOWEST_COST_WITH_BID_CAP'), edit('bidAmount', 40, 2)]);
    expect(fields.map(fieldSummary)).toEqual(['Bid strategy: Maximize conversions with a target CPA → Maximize clicks', 'Target CPA: €40.00 → Removed', 'Max CPC limit: Not set → €2.00']);
    expect(new Set(fields.map(({ key }) => key)).size).toBe(3);
    // Under one strategy it is one amount that moves. madison-agentd sends a strategy that stays with no value before.
    expect(lines([set('bidStrategy', 'COST_CAP'), edit('bidAmount', 40, 35)])).toEqual(['Bid strategy: Maximize conversions with a target CPA', 'Target CPA: €40.00 → €35.00']);
    expect(lines([edit('bidAmount', 40, 35)])).toEqual(['Bid amount: €40.00 → €35.00']);
  });

  it('never rounds two different amounts to the same text', () => {
    expect(lines([edit('cpcBid', 0.011, 0.014), edit('roasAverageFloor', 1.00001, 1.00004)])).toEqual(['Max CPC: €0.011 → €0.014', 'Target ROAS: 100.001% → 100.004%']);
    expect(formatMoney(0.1 + 0.2, 'EUR')).toBe('€0.30');
  });

  it('gives every other amount its unit', () => {
    expect(lines([set('targetCpa', 30), set('targetRoas', 2), set('platformSpecificData.spendCap', 500)])).toEqual(['Target CPA: €30.00', 'Target ROAS: 200%', 'Spend cap: €500.00']);
    expect(lines([set('platformSpecificData.dailyMinSpendTarget', 10)], meta)).toEqual(['Daily min spend target: $10.00']);
    const period = (type: string) => lines([set('budgetValue', 2), set('budgetValueType', type), set('timeStart', 1_893_499_200)], meta);
    expect(period('ABSOLUTE').slice(0, 1)).toEqual(['Budget value: $2.00']);
    expect(period('MULTIPLIER')).toEqual(['Budget value: 2', 'Budget value type: Multiplier', 'Time start: 1 Jan 2030, 12:00 UTC']);
  });

  it('says when an edit takes a bid away', () => {
    expect(lines([edit('bidAmount', 12, null), edit('bidStrategy', 'COST_CAP', 'LOWEST_COST_WITHOUT_CAP')])).toEqual([
      'Target CPA: €12.00 → Removed', 'Bid strategy: Maximize conversions with a target CPA → Maximize conversions',
    ]);
  });
});

describe('keywords', () => {
  it('writes each match type in Google syntax, and a bare text as broad', () => {
    expect([keywordSyntax({ text: 'a b', match: 'exact' }), keywordSyntax({ text: 'a b', match: 'phrase' }), keywordSyntax({ text: 'a b', match: 'broad' })]).toEqual(['[a b]', '"a b"', 'a b']);
    const { fields, ids } = read([set('keywords', ['plain', { text: 'bike bell', matchType: 'EXACT' }]), set('adSetId', '300')], { ...google, creates: true, keywordWrite: 'keyword', operation: 'addAdKeywords' });
    expect(fields).toEqual([{ kind: 'keywords', key: 'keywords', label: 'Keywords', negative: false, items: [{ text: 'plain', match: 'broad', status: 'added' }, { text: 'bike bell', match: 'exact', status: 'added' }] }]);
    expect(ids).toEqual([{ label: 'Ad group ID', value: '300' }]);
  });

  it('shows a match type and a budget type that Madison does not know as they are', () => {
    const { fields } = read([set('keywords', [{ text: 'bike', matchType: 'BROAD_NEW' }])], { ...google, creates: true, keywordWrite: 'keyword', operation: 'addAdKeywords' });
    expect(fields[0]!.kind).not.toBe('keywords');
    expect(JSON.stringify(fields)).toContain('Match type: Broad new');
    const budget = JSON.stringify(read([set('budgetAmount', 25), set('budgetType', 'weekly')], { ...google, creates: true }).fields);
    expect(budget).toContain('weekly');
    expect(budget).not.toContain('a day');
  });

  it('shows an old budget type that Madison does not know in a row of its own', () => {
    expect(lines([edit('budget.amount', 40, 60), edit('budget.type', 'weekly', 'daily')])).toEqual([
      'Budget: €40.00 → €60.00 a day',
      'Budget, type: weekly → daily',
    ]);
  });

  it.each(['dailyBudget', 'unitCost', 'spendingLimit', 'maxBudget'])('gives the amount of %s in the currency of the ad account', (field) => {
    expect(lines([set(field, 25)])[0]).toContain('€25.00');
  });

  it('gives the bid of an entry in a list in the currency of the ad account', () => {
    expect(JSON.stringify(read([set('targets', [{ name: 'Close match', bid: 0.75 }])], { ...google, creates: true }).fields)).toContain('Bid: €0.75');
  });

  it('reads an edit of a negative list as what it adds and removes', () => {
    const { fields } = read([set('add', [{ text: 'jobs', matchType: 'BROAD' }]), set('remove', [{ text: 'free', matchType: 'PHRASE' }])], { ...google, keywordWrite: 'negative_keyword', operation: 'editCampaignNegativeKeywords' });
    expect(fields.map((field) => [field.label, field.kind === 'keywords' && field.negative, fieldSummary(field)])).toEqual([
      ['Negative keywords added', true, 'Negative keywords added: jobs'],
      ['Negative keywords removed', true, 'Negative keywords removed: 1 removed'],
    ]);
  });

  it('says a replacement is the whole new list, and reads `negative` as the kind of keyword', () => {
    expect(read([set('keywords', ['a'])], { ...google, keywordWrite: 'negative_keyword', operation: 'replaceCampaignNegativeKeywords' }).fields[0]).toMatchObject({ label: 'Negative keywords, the whole new list', negative: true });
    const { fields } = read([set('keywords', ['a']), set('negative', true)], { ...google, keywordWrite: 'negative_keyword', operation: 'addAdKeywords' });
    expect(fields).toHaveLength(1);
    expect(fields[0]).toMatchObject({ label: 'Negative keywords', negative: true });
  });

  it('says that the keywords of an ad edit replace a list nobody read, and not for a new ad or an added keyword', () => {
    const field = (context: Partial<FieldContext>, entry = set('targeting.keywords', ['a'])) => read([entry], { ...google, ...context }).fields[0];
    expect(field({})).toMatchObject({ label: 'Keywords, the whole new list', warning: 'Replaces the keywords of the whole ad group, not known here. Keywords not in this list are removed.' });
    expect(field({}, set('targeting.negativeKeywords', []))).toMatchObject({ label: 'Negative keywords, the whole new list', warning: expect.stringContaining('the negative keywords of the whole ad group'), items: [] });
    expect(field({ keywordWrite: 'negative_keyword', operation: 'replaceCampaignNegativeKeywords' })).toMatchObject({ warning: 'Replaces the list in use, not known here. Keywords not in this list are removed.' });
    for (const other of [field({ creates: true }), field({ keywordWrite: 'keyword', operation: 'addAdKeywords' })]) {
      expect(other).not.toHaveProperty('warning');
      expect(other.label).toBe('Keywords');
    }
    // Also for a list with a type of match that Madison does not know, which shows as it is.
    expect(field({}, set('targeting.keywords', [{ text: 'a', matchType: 'near' }]))).toMatchObject({ kind: 'list', warning: 'Keywords not in this list are removed.' });
    // With the old list known, what it removes shows; whose list it is still needs a word.
    expect(field({}, edit('targeting.keywords', ['b'], ['a']))).toMatchObject({ label: 'Keywords', warning: 'Changes the keywords of the whole ad group, not only of this ad.' });
  });

  it('reads `add` and `remove` of any other write as plain lists', () => {
    expect(read([set('add', ['x'])], { ...google, operation: 'updateAdLabels' }).fields).toEqual([{ kind: 'list', key: 'add', label: 'Add', items: [{ text: 'x', status: 'added' }], beforeUnknown: false }]);
  });

  it('says that a new set of shared negative lists detaches the others, an empty one too', () => {
    for (const ids of [['5001'], []]) {
      expect(read([set('listIds', ids)], { ...google, operation: 'updateCampaignNegativeKeywordLists' }).fields).toEqual([{
        kind: 'list', key: 'listIds', label: 'Negative keyword list IDs, the whole new set', beforeUnknown: false, items: ids.map((text) => ({ text, status: 'kept' })),
        warning: 'Replaces every negative list of the campaign, not known here. Lists not in this set are detached.',
      }]);
    }
  });

  it('never reads the ids of shared negative lists as keywords', () => {
    const { fields } = read([set('add', ['5001']), set('remove', ['5002'])], { ...google, operation: 'updateCampaignNegativeKeywordLists' });
    expect(fields.map((field) => [field.kind, field.label, field.kind === 'list' && field.items])).toEqual([
      ['list', 'Negative keyword list IDs added', [{ text: '5001', status: 'added' }]], ['list', 'Negative keyword list IDs removed', [{ text: '5002', status: 'removed' }]],
    ]);
  });
});

describe('lists', () => {
  it('compares entry by entry, with countries and languages by name', () => {
    expect(read([edit('targeting.countries', ['ES', 'PT'], ['ES', 'DE'])]).fields).toEqual([{
      kind: 'list', key: 'targeting.countries', label: 'Countries', beforeUnknown: false,
      items: [{ text: 'Spain', status: 'kept' }, { text: 'Germany', status: 'added' }, { text: 'Portugal', status: 'removed' }],
    }]);
    expect(lines([set('targeting.languages', ['es', 'en'])])).toEqual(['Languages: Spanish, English']);
  });

  it('compares entries by id, whether or not a side sends their names', () => {
    const items = (before: unknown[], after: unknown[]) => {
      const [field] = read([edit('targeting.cities', before, after)]).fields;
      return field.kind === 'list' ? field.items.map(({ text, detail, status }) => [text, detail, status]) : null;
    };
    expect(items([{ key: '1', name: 'Madrid' }, { key: '2', name: 'Paris' }], [{ key: '1' }, { key: '3' }])).toEqual([['Madrid (key 1)', undefined, 'kept'], ['Key: 3', undefined, 'added'], ['Paris (key 2)', undefined, 'removed']]);
    expect(items([{ key: '1', name: 'Madrid' }], ['1'])).toEqual([['Madrid (key 1)', undefined, 'kept']]);
    // Anything but the name is a change of the entry.
    expect(items([{ id: '1', name: 'Madrid', radius: 10 }], [{ radius: 25, id: '1' }])).toEqual([['Madrid (ID 1)', 'Radius: 25', 'added'], ['Madrid (ID 1)', 'Radius: 10', 'removed']]);
  });

  it('shows the id or key beside every name, and keeps the name an entry already had', () => {
    const texts = (diff: AdChangeDiffEntry) => read([diff], meta).fields.flatMap((field) => (field.kind === 'list' ? field.items.map(({ text, status }) => `${status} ${text}`) : []));
    // The names say the same: the ids say that it is another interest.
    expect(texts(edit('targeting.interests', [{ id: '6003', name: 'Accounting' }], [{ id: '6999', name: 'Accounting' }]))).toEqual(['added Accounting (ID 6999)', 'removed Accounting (ID 6003)']);
    expect(texts(edit('targeting.cities', [{ key: '1', name: 'Madrid' }], [{ key: '1', name: 'Paris' }]))).toEqual(['kept Madrid (key 1)']);
    const [renamed] = read([edit('targeting.cities', [{ key: '1', name: 'Madrid' }], [{ key: '1', name: 'Paris' }])], meta).fields;
    expect(renamed).toMatchObject({ items: [{ text: 'Madrid (key 1)', detail: 'Name in the request: Paris' }] });
    expect(texts(set('targeting.regions', [{ key: 3, name: 'Bavaria' }]))).toEqual(['kept Bavaria (key 3)']);
  });

  it('leaves no value of an entry out, whatever the entry is', () => {
    const only = (value: unknown) => {
      const [field] = read([set('entries', [value])], { ...meta, creates: true }).fields;
      return field.kind === 'list' ? [field.items[0].text, field.items[0].detail] : null;
    };
    expect(only({ key: '1', name: 'Madrid', radius: 25, distanceUnit: 'mile' })).toEqual(['Madrid (key 1)', 'Radius: 25 mi']);
    expect(only({ key: '1', name: 'Madrid', radius: 25, distanceUnit: 'kilometer', country: 'ES' })).toEqual(['Madrid (key 1)', 'Radius: 25 km, Country: ES']);
    expect(only({ key: '1', name: 'Madrid', radius: 25, distanceUnit: 'league' })).toEqual(['Madrid (key 1)', 'Radius: 25, Distance unit: league']);
    expect(only({ id: '7', key: '1', name: 'Madrid' })).toEqual(['Madrid (ID 7)', 'Key: 1']);
    expect(only({ header: 'Types', values: ['A'], status: 'paused' })).toEqual(['Types: A', 'Status: Paused']);
    expect(only({ dayOfWeek: 'MONDAY', startHour: 8, endHour: 18, bidModifier: 1.5 })).toEqual(['Monday 08:00 to 18:00', 'Bid modifier: +50%']);
    expect(only({ key: 'utm', value: 'x', status: 'paused' })).toEqual(['utm=x', 'Status: Paused']);
    expect(only({ text: 'Pricing', name: 'Prices', id: '9' })).toEqual(['Pricing', 'Name: Prices, ID: 9']);
    // An entry inside another value keeps its own values too.
    expect(lines([set('excluded', { cities: [{ key: '1', name: 'Madrid', radius: 25 }] })], { ...meta, creates: true })).toEqual(['Excluded: Cities: Madrid (key 1) (Radius: 25)']);
  });

  it('reads sitelinks, snippets, schedules and audiences in words', () => {
    const items = (field: string, value: unknown) => {
      const [first] = read([set(field, value)], { ...google, creates: true }).fields;
      return first.kind === 'list' ? first.items.map(({ text, detail }) => [text, detail]) : null;
    };
    expect(items('sitelinks', [{ text: 'Pricing', linkUrl: 'https://www.example.com/pricing', description1: 'One', description2: 'Two' }])).toEqual([['Pricing', 'example.com/pricing · One · Two']]);
    expect(items('structuredSnippets', [{ header: 'Types', values: ['A', 'B'] }])).toEqual([['Types: A, B', undefined]]);
    expect(items('adSchedule', [{ dayOfWeek: 'MONDAY', startHour: 8, startMinute: 0, endHour: 18, endMinute: 30 }])).toEqual([['Monday 08:00 to 18:30', undefined]]);
    expect(items('targeting.interests', [{ id: '6003', name: 'Accounting' }, { id: '6004' }])).toEqual([['Accounting (ID 6003)', undefined], ['ID 6004', undefined]]);
  });

  it('never shows JSON, whatever the record', () => {
    const shown = lines([set('placementAssets', { rules: [{ placement: 'story', nested: { deep: true, list: [1, { a: null }] } }] }), set('odd', [[1, 2], { a: { b: 'c' } }]), set('empty', {})]);
    expect(shown.join('\n')).not.toMatch(/[{}"]|\[|undefined|\[object/);
    expect(shown[0]).toContain('Placement: story');
  });
});

describe('labels and ids', () => {
  it('keeps every value: each entry is a field or an id', () => {
    const diff = [set('name', 'X'), set('campaignId', '1'), set('status', 'PAUSED'), set('assetGroupId', '2'), set('labelColor', 'red'), set('networkSettings.searchPartners', false)];
    const { fields, ids } = read(diff, { ...google, creates: true, path: '/v1/{assetGroupId}' });
    expect(fields.length + ids.length).toBe(diff.length);
    expect(ids).toEqual([{ label: 'Campaign ID', value: '1' }, { label: 'Asset group ID', value: '2' }]);
    expect(fields.map(fieldSummary)).toEqual(['Status: Paused', 'Name: X', 'Label color: red', 'Search partners: Off']);
  });

  it('keeps an id an edit moves as a value, and takes any id the path names', () => {
    expect(lines([edit('campaignId', '1', '2')])).toEqual(['Campaign ID: 1 → 2']);
    expect(read([set('conversionActionId', '9')], { ...google, path: '{conversionActionId}' })).toEqual({ fields: [], ids: [{ label: 'Conversion action ID', value: '9' }] });
  });

  it('puts what staff check first at the top of a new object, and calls an ad set by the network\'s word', () => {
    const diff = [set('adSetName', 'G'), set('countries', ['ES']), set('budgetType', 'daily'), set('budgetAmount', 25)];
    expect(lines(diff, { ...google, creates: true })).toEqual(['Budget: €25.00 a day', 'Countries: Spain', 'Ad group name: G']);
    expect(lines([set('adSetName', 'G')], { ...meta, creates: true })).toEqual(['Ad set name: G']);
  });

  it('reads the status lines of a change to several campaigns by campaign', () => {
    expect(lines([edit('campaigns.google:111.status', 'active', 'paused')])).toEqual(['Campaign 111, status: Active → Paused']);
  });

  it('shows where a copy goes as a value, and what it copies by its id', () => {
    expect(read([set('adId', '900'), set('adSetId', '301')], { ...meta, creates: true, operation: 'createAdCopy', path: '{adId}' })).toMatchObject({
      ids: [{ label: 'Ad ID', value: '900' }], fields: [{ label: 'Copy goes into ad set ID', after: '301' }],
    });
  });

  it('shows the audience of a new ad as a value, not as a place', () => {
    expect(lines([set('audienceId', '77')], { ...google, creates: true })).toEqual(['Audience ID: 77']);
  });

  it('keeps exact codes as they are', () => {
    expect(lines([set('tracking.pixelId', 'C4AB12'), set('dsaBeneficiary', 'ACME'), set('renamePrefix', 'COPY')])).toEqual(['Tracking, pixel ID: C4AB12', 'DSA beneficiary: ACME', 'Rename prefix: COPY']);
    expect(lines([set('video.url', 'https://x.com/a.mp4'), set('video.id', '9')])).toEqual(['Video, URL: https://x.com/a.mp4', 'Video, ID: 9']);
    expect(lines([set('customEventStr', 'SIGN_UP_BTN'), set('merchantCenter.feedLabel', 'ES_SHOES')])).toEqual(['Custom event str: SIGN_UP_BTN', 'Merchant center, feed label: ES_SHOES']);
  });

  it('reads a time without an offset as it was written, never in the time zone of the browser', () => {
    expect(lines([set('startDate', '2026-10-20T00:30'), set('endDate', '2026-10-20 23:30'), set('endTime', '2026-10-20T00:30:00+0200')])).toEqual([
      'Start date: 20 Oct 2026, 00:30', 'End date: 20 Oct 2026, 23:30', 'End time: 19 Oct 2026, 22:30 UTC',
    ]);
  });

  it('leaves text a person wrote as it is, and dates as dates', () => {
    expect(lines([set('name', 'SALE_2026'), set('startDate', '2026-10-20'), set('endTime', '2026-10-31T22:59:00Z')])).toEqual(['Name: SALE_2026', 'Start date: 20 Oct 2026', 'End time: 31 Oct 2026, 22:59 UTC']);
  });
});
