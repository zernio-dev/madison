import { describe, expect, it } from 'vitest';
import type { AdChangeDiffEntry } from '@/components/ads/changes/types';
import {
  adCopyFromDiff,
  creativesFromDiff,
  holdsAdCopy,
  compareLines,
  copyChangeSummary,
  copyPlatformOf,
  countedLength,
  ctaLabel,
  displayHost,
  lengthTone,
  rawLinesOf,
  searchAdHeadlines,
  type CopyGroup,
} from '../ad-copy';

const entry = (field: string, after: unknown, before: unknown = null): AdChangeDiffEntry => ({
  field,
  after,
  before,
  beforeAvailable: before !== null,
});

describe('ad copy', () => {
  it('knows Google and Meta by any of their platform values', () => {
    expect(['google', 'googleads', 'Google'].map(copyPlatformOf)).toEqual(['google', 'google', 'google']);
    expect(['meta', 'metaads', 'facebook', 'instagram'].map(copyPlatformOf)).toEqual(['meta', 'meta', 'meta', 'meta']);
    expect(copyPlatformOf('linkedin')).toBeNull();
  });

  it('counts Google text after its tags resolve, as Zernio does before staging, and Meta text as written', () => {
    const google = (text: string) => countedLength({ text, platform: 'google' });
    expect(google('{KeyWord:Cargo Bike} Docs')).toBe('Cargo Bike Docs'.length);
    expect(google('{KeyWord} Docs')).toBe(' Docs'.length);
    expect(google('{LOCATION(City):Madrid} API')).toBe('Madrid API'.length);
    expect(google('{=IF(device=mobile,Book a test ride today):Acme Bikes}')).toBe('Book a test ride today'.length);
    expect(google('Ends {COUNTDOWN(2026/12/31 23:59:00)}')).toBe('Ends '.length + 8);
    expect(countedLength({ text: '{KeyWord:Cargo Bike} Docs', platform: 'meta' })).toBe(25);
  });

  it('marks a line over a hard limit as over and one over a soft limit as long', () => {
    expect(lengthTone({ length: 31, group: { limit: 30, hard: true } })).toBe('over');
    expect(lengthTone({ length: 30, group: { limit: 30, hard: true } })).toBe('ok');
    expect(lengthTone({ length: 130, group: { limit: 125, hard: false } })).toBe('long');
    expect(lengthTone({ length: 999, group: { limit: null, hard: false } })).toBe('ok');
  });

  it('reads text assets as strings, string lists or Google pinned objects, and nothing else', () => {
    expect(rawLinesOf('One')).toEqual([{ text: 'One', pin: null }]);
    expect(rawLinesOf(['A', 'B'])).toEqual([
      { text: 'A', pin: null },
      { text: 'B', pin: null },
    ]);
    expect(rawLinesOf([{ text: 'A', pinnedField: 'HEADLINE_2' }])).toEqual([{ text: 'A', pin: 2 }]);
    expect(rawLinesOf('')).toEqual([]);
    expect(rawLinesOf(40)).toBeNull();
    expect(rawLinesOf([{ url: 'x' }])).toBeNull();
  });

  it('leaves lines with a value that a copy line does not show to the list of values', () => {
    const fieldsOf = (after: unknown) =>
      adCopyFromDiff({ diff: [{ field: 'headlines', before: null, after, beforeAvailable: false }], platform: 'google', creates: true })
        ?.fields;
    expect(fieldsOf([{ text: 'A', pinnedField: 'HEADLINE_1' }, 'B'])).toEqual(new Set(['headlines']));
    expect(fieldsOf([{ text: 'A', pinnedField: null }])).toEqual(new Set(['headlines']));
    expect(fieldsOf([{ text: 'A', status: 'paused' }])).toBeUndefined();
    expect(fieldsOf([{ text: 'A', pinnedField: 'SOMEWHERE' }])).toBeUndefined();
  });

  it('compares an edit by text: kept, added, removed, and a moved pin', () => {
    const lines = compareLines({
      before: [
        { text: 'Keep', pin: 1 },
        { text: 'Gone', pin: null },
      ],
      after: [
        { text: 'Keep', pin: 2 },
        { text: 'New', pin: null },
      ],
    });
    expect(lines).toEqual([
      { text: 'Keep', pin: 2, status: 'kept', pinBefore: 1 },
      { text: 'New', pin: null, status: 'added' },
      { text: 'Gone', pin: null, status: 'removed' },
    ]);
  });

  it('reads a Google ad edit as headlines, descriptions and paths, and leaves the other fields to the caller', () => {
    const read = adCopyFromDiff({
      platform: 'google',
      creates: false,
      diff: [
        entry('path2', 'pricing', ''),
        entry(
          'headlines',
          [{ text: 'Cargo Bikes', pinnedField: 'HEADLINE_1' }, { text: 'Free test ride' }],
          [{ text: 'Cargo Bikes', pinnedField: 'HEADLINE_1' }, { text: 'Old one' }],
        ),
        entry('descriptions', ['Ride everywhere.'], ['Ride everywhere.']),
        entry('path1', 'api', 'api'),
        entry('finalUrls', ['https://www.example.com/cargo-bike']),
        entry('status', 'paused', 'active'),
      ],
    });
    expect(read?.model.platform).toBe('google');
    expect(read?.model.groups.map((group) => group.kind)).toEqual(['headline', 'description', 'path']);
    expect(read?.model.groups[0].lines.map((line) => [line.text, line.status, line.pin])).toEqual([
      ['Cargo Bikes', 'kept', 1],
      ['Free test ride', 'added', null],
      ['Old one', 'removed', null],
    ]);
    expect(read?.model.groups[2].lines.map((line) => [line.label, line.text, line.status])).toEqual([
      ['Path 1', 'api', 'kept'],
      ['Path 2', 'pricing', 'added'],
    ]);
    expect(read?.model.finalUrl).toBe('https://www.example.com/cargo-bike');
    expect(read?.model.preview).toBeNull();
    expect([...(read?.fields ?? [])].sort()).toEqual(['descriptions', 'headlines', 'path1', 'path2']);
  });

  it('reads a Meta create, top-level or under creative, in Meta order with the button worded', () => {
    const read = adCopyFromDiff({
      platform: 'facebook',
      creates: true,
      diff: [
        entry('creative.callToAction', 'SIGN_UP'),
        entry('headlines', ['Ride everywhere']),
        entry('bodies', ['One bike', 'Ride further']),
        entry('name', 'Ad 1'),
      ],
    });
    expect(read?.model.groups.map((group) => [group.kind, group.lines.map((line) => line.text)])).toEqual([
      ['primaryText', ['One bike', 'Ride further']],
      ['metaHeadline', ['Ride everywhere']],
      ['cta', ['Sign up']],
    ]);
    expect(read?.model.groups.every((group) => group.lines.every((line) => line.status === 'kept'))).toBe(true);
    expect(read?.model.preview).toBe('feed');
  });

  it('previews an edit of an ad as the part it sends, and no edit that is not one search or feed ad', () => {
    const preview = (platform: string, diff: AdChangeDiffEntry[], editsAd = true) => {
      const read = adCopyFromDiff({ platform, creates: false, editsAd, diff });
      return [read?.model.preview, read?.model.partial];
    };
    const pinned = [{ text: 'New', pinnedField: 'HEADLINE_1' }];
    expect(preview('google', [entry('headlines', ['New'], ['Old']), entry('path1', 'api', 'docs')])).toEqual(['search', true]);
    expect(preview('google', [entry('headlines', pinned, ['Old'])])).toEqual(['search', true]);
    expect(preview('google', [entry('headlines', ['1', '2', '3', '4', '5', '6'], ['Old'])])).toEqual(['search', true]);
    // A display ad takes up to five headlines, and nothing says this is not one.
    expect(preview('google', [entry('headlines', ['New'], ['Old'])])).toEqual([null, true]);
    expect(preview('facebook', [entry('creative.body', 'New', 'Old')])).toEqual(['feed', true]);
    expect(preview('google', [entry('descriptions', ['New'], ['Old'])])).toEqual([null, true]);
    expect(preview('google', [entry('demandGen.headlines', pinned, ['Old'])])).toEqual([null, true]);
    expect(preview('google', [entry('headlines', pinned, ['Old']), entry('longHeadlines', ['Long'], ['Was'])])).toEqual([null, true]);
    // An asset group sends the same keys as a search ad.
    expect(preview('google', [entry('headlines', pinned, ['Old'])], false)).toEqual([null, true]);
  });

  it('knows a search ad for a campaign that exists by what only a search ad has', () => {
    const preview = (...diff: AdChangeDiffEntry[]) =>
      adCopyFromDiff({ platform: 'google', creates: true, diff: [entry('headline', 'Cargo Bikes'), ...diff] })?.model.preview;
    expect(preview(entry('existingCampaignId', '1'), entry('keywords', ['cargo bike']))).toBe('search');
    expect(preview(entry('adSetId', '2'), entry('additionalHeadlines', [{ text: 'More', pinnedField: 'HEADLINE_2' }]))).toBe('search');
    expect(preview(entry('adSetId', '2'), entry('additionalHeadlines', ['More']))).toBeNull();
    expect(preview(entry('existingCampaignId', '1'))).toBeNull();
    expect(preview(entry('keywords', ['cargo bike']))).toBeNull();
    expect(preview(entry('campaignType', 'display'), entry('existingCampaignId', '1'), entry('keywords', ['cargo bike']))).toBeNull();
  });

  it('carries the sitelinks and callouts of a search ad, and the picture or video of a feed ad', () => {
    const search = adCopyFromDiff({
      platform: 'google',
      creates: true,
      diff: [
        entry('campaignType', 'search'),
        entry('headline', 'A'),
        entry('sitelinks', [{ text: 'Pricing', linkUrl: 'https://x.com' }]),
        entry('callouts', ['No card']),
      ],
    });
    expect(search?.model).toMatchObject({ sitelinks: ['Pricing'], callouts: ['No card'] });
    const media = (...diff: AdChangeDiffEntry[]) =>
      adCopyFromDiff({ platform: 'meta', creates: true, diff: [entry('headline', 'A'), ...diff] })?.model.media;
    expect(media(entry('imageUrl', 'https://x.com/a.png'))).toEqual({ kind: 'image', url: 'https://x.com/a.png' });
    expect(media(entry('video.url', 'https://x.com/a.mp4'), entry('imageUrl', 'https://x.com/a.png'))).toEqual({ kind: 'video' });
    expect([media(entry('video.id', '9')), media(entry('creative.videoId', '9'))]).toEqual([{ kind: 'video' }, { kind: 'video' }]);
    const picture = { kind: 'image', url: 'https://x.com/b.png' };
    expect(media(entry('carouselCards', [{ imageUrl: picture.url }, { imageUrl: 'https://x.com/c.png' }]))).toEqual(picture);
    expect(media(entry('placementAssets.defaultImageUrl', picture.url))).toEqual(picture);
    expect(media(entry('dynamicCreative.videoUrls', ['https://x.com/a.mp4']))).toEqual({ kind: 'video' });
    expect(media(entry('imageUrl', 'javascript:alert(1)'))).toBeNull();
  });

  it('says when an edit of copy could not read the old lines, and not for a new ad', () => {
    const group = (creates: boolean) =>
      adCopyFromDiff({ platform: 'google', creates, diff: [entry('headlines', ['New'])] })?.model.groups[0];
    expect(group(false)?.beforeUnknown).toBe(true);
    expect(group(true)?.beforeUnknown).toBeUndefined();
  });

  it('reads each of several creatives as an ad, with its other values apart', () => {
    const creatives = creativesFromDiff({
      platform: 'facebook',
      diff: [entry('creatives', [{ name: 'One', headline: 'A', body: 'B', linkUrl: 'https://x.com', urlTags: 'a=b' }, { headline: 'C' }])],
    });
    expect(creatives.map(({ name, model, rest }) => [name, model?.groups.map(({ kind }) => kind), rest.map(({ field }) => field)])).toEqual(
      [
        ['One', ['primaryText', 'metaHeadline'], ['linkUrl', 'urlTags']],
        ['Ad 2', ['metaHeadline'], []],
      ],
    );
    expect(creativesFromDiff({ platform: 'facebook', diff: [entry('headline', 'A')] })).toEqual([]);
  });

  it('keeps each value of an ad of `creatives` that has no place of its own: nothing, and a name that is no name', () => {
    const [one] = creativesFromDiff({ platform: 'facebook', diff: [entry('creatives', [{ name: ' ', headline: 'A', body: null }])] });
    expect([one!.name, one!.rest.map(({ field, after }) => [field, after])]).toEqual([
      'Ad 1',
      [
        ['name', ' '],
        ['body', null],
      ],
    ]);
  });

  it('does not read a line with two pins as one with the first pin', () => {
    const line = { text: 'A', pinnedField: 'HEADLINE_1', pin: 'HEADLINE_2' };
    expect(rawLinesOf([line], { strict: true })).toBeNull();
    expect(rawLinesOf([{ text: 'A', pinnedField: 'HEADLINE_1' }], { strict: true })).toHaveLength(1);
  });

  it('gives a Demand Gen headline its 40 characters, and draws no search ad for Demand Gen or Performance Max', () => {
    const demandGen = adCopyFromDiff({
      platform: 'google',
      creates: true,
      diff: [entry('demandGen.headlines', ['Take the kids to school on a bike'])],
    });
    expect(demandGen?.model.groups[0]).toMatchObject({ kind: 'headline', limit: 40, hard: true });
    expect(demandGen?.model.preview).toBeNull();
    const pmax = adCopyFromDiff({ platform: 'google', creates: true, diff: [entry('assetGroup.headlines', ['Cargo Bikes'])] });
    expect(pmax?.model.groups[0].limit).toBe(30);
    expect(pmax?.model.preview).toBeNull();
    const search = adCopyFromDiff({
      platform: 'google',
      creates: true,
      diff: [entry('campaignType', 'search'), entry('headline', 'Cargo Bikes')],
    });
    expect(search?.model.preview).toBe('search');
  });

  it('reads a Google search ad create in the shape Zernio takes: the long headline joins the 30-character headlines', () => {
    const read = adCopyFromDiff({
      platform: 'googleads',
      creates: true,
      diff: [
        entry('campaignType', 'search'),
        entry('additionalHeadlines', [{ text: 'Brand', pinnedField: 'HEADLINE_1' }, 'Third']),
        entry('body', 'One bike for the whole family.'),
        entry('longHeadline', 'Take the kids to school on a cargo bike'),
        entry('headline', 'Cargo Bikes'),
        entry('additionalDescriptions', ['Free delivery in town.']),
        entry('businessName', 'Acme Bikes'),
      ],
    });
    const headlines = read?.model.groups.find((group) => group.kind === 'headline');
    expect(headlines?.limit).toBe(30);
    expect(headlines?.lines.map((line) => [line.text, line.pin])).toEqual([
      ['Cargo Bikes', null],
      ['Take the kids to school on a cargo bike', null],
      ['Brand', 1],
      ['Third', null],
    ]);
    expect(read?.model.groups.find((group) => group.kind === 'description')?.lines.map((line) => line.text)).toEqual([
      'One bike for the whole family.',
      'Free delivery in town.',
    ]);
    expect(read?.model.groups.some((group) => group.kind === 'longHeadline')).toBe(false);
    expect(read?.model.preview).toBe('search');
  });

  it('reads a Google display create with its long headline at 90, and draws no search ad for it or a Performance Max asset group', () => {
    const display = adCopyFromDiff({
      platform: 'google',
      creates: true,
      diff: [
        entry('headline', 'Cargo Bikes'),
        entry('longHeadline', 'Take the kids to school on a cargo bike'),
        entry('body', 'One bike.'),
      ],
    });
    expect(display?.model.groups.map((group) => [group.kind, group.limit])).toEqual([
      ['headline', 30],
      ['longHeadline', 90],
      ['description', 90],
    ]);
    expect(display?.model.preview).toBeNull();
    const assetGroup = adCopyFromDiff({ platform: 'google', creates: true, diff: [entry('name', 'Group'), entry('path1', 'api')] });
    expect(assetGroup?.model.preview).toBeNull();
  });

  it('reads a field the read found empty as added, not as a field it cannot read', () => {
    const read = adCopyFromDiff({
      platform: 'google',
      creates: false,
      diff: [{ field: 'path2', before: null, after: 'pricing', beforeAvailable: true }],
    });
    expect(read?.model.groups[0].lines).toEqual([{ text: 'pricing', pin: null, status: 'added', label: 'Path 2' }]);
  });

  it('reads Advantage+ creative titles as Meta headlines', () => {
    const read = adCopyFromDiff({
      platform: 'meta',
      creates: true,
      diff: [entry('dynamicCreative.titles', ['Ride everywhere']), entry('dynamicCreative.bodies', ['One bike'])],
    });
    expect(read?.model.groups.map((group) => group.kind)).toEqual(['primaryText', 'metaHeadline']);
  });

  it('compares a Meta creative edit line by line, with the button worded on both sides', () => {
    const read = adCopyFromDiff({
      platform: 'facebook',
      creates: false,
      diff: [
        entry('creative.bodies', ['One bike', 'Ride further'], ['One bike', 'Old text']),
        entry('creative.callToAction', 'SIGN_UP', 'LEARN_MORE'),
      ],
    });
    expect(read?.model.groups.map((group) => group.lines.map((line) => [line.text, line.status]))).toEqual([
      [
        ['One bike', 'kept'],
        ['Ride further', 'added'],
        ['Old text', 'removed'],
      ],
      [
        ['Sign up', 'added'],
        ['Learn more', 'removed'],
      ],
    ]);
    expect(read?.model.preview).toBeNull();
  });

  it('reads copy only from ad and creative changes: an audience description is not ad copy', () => {
    expect(holdsAdCopy({ type: 'ad_update' })).toBe(true);
    expect(holdsAdCopy({ type: 'ad_create' })).toBe(true);
    expect(holdsAdCopy({ type: 'operation', request: { operation: 'updateAdCreative' } })).toBe(true);
    expect(holdsAdCopy({ type: 'operation', request: { operation: 'createGoogleAssetGroup' } })).toBe(true);
    expect(
      ['createMessagingAd', 'createCtwaAd', 'createCallAd'].every((operation) =>
        holdsAdCopy({ type: 'operation', request: { operation } }),
      ),
    ).toBe(true);
    expect(holdsAdCopy({ type: 'operation', request: { operation: 'createAdAudience' } })).toBe(false);
    expect(holdsAdCopy({ type: 'campaign_update' })).toBe(false);
  });

  it('leaves a copy field that holds no line in the list of values, so it shows somewhere', () => {
    const read = adCopyFromDiff({
      platform: 'meta',
      creates: false,
      diff: [entry('creative.headlines', ['A'], ['A']), { field: 'creative.description', before: null, after: '', beforeAvailable: true }],
    });
    expect([...(read?.fields ?? [])]).toEqual(['creative.headlines']);
  });

  it('reads no copy from a change without any, or on a network it does not know', () => {
    expect(adCopyFromDiff({ platform: 'google', creates: false, diff: [entry('budget.amount', 80, 50)] })).toBeNull();
    expect(adCopyFromDiff({ platform: 'linkedin', creates: true, diff: [entry('headlines', ['A'])] })).toBeNull();
  });

  it('sums up a group in one line for the row', () => {
    const group = (lines: CopyGroup['lines']): CopyGroup => ({ kind: 'headline', label: 'Headlines', limit: 30, hard: true, lines });
    expect(
      copyChangeSummary(
        group([
          { text: 'A', pin: null, status: 'added' },
          { text: 'B', pin: null, status: 'removed' },
          { text: 'C', pin: 1, status: 'kept', pinBefore: null },
        ]),
      ),
    ).toBe('Headlines: 1 added, 1 removed, 1 pin moved');
    expect(
      copyChangeSummary(
        group([
          { text: 'A', pin: null, status: 'kept' },
          { text: 'B', pin: null, status: 'kept' },
        ]),
      ),
    ).toBe('Headlines: 2');
    expect(copyChangeSummary(group([{ text: 'Only one', pin: null, status: 'kept' }]))).toBe('Headlines: Only one');
  });

  it('places pinned headlines at their position in the search ad preview', () => {
    const group: CopyGroup = {
      kind: 'headline',
      label: 'Headlines',
      limit: 30,
      hard: true,
      lines: [
        { text: 'A', pin: null, status: 'kept' },
        { text: 'Brand', pin: 1, status: 'kept' },
        { text: 'Gone', pin: null, status: 'removed' },
        { text: 'B', pin: null, status: 'added' },
      ],
    };
    expect(searchAdHeadlines(group)).toEqual(['Brand', 'A', 'B']);
    const rotating: CopyGroup = {
      ...group,
      lines: [
        { text: 'A', pin: 1, status: 'kept' },
        { text: 'B', pin: 1, status: 'kept' },
        { text: 'C', pin: null, status: 'kept' },
      ],
    };
    expect(searchAdHeadlines(rotating)).toEqual(['A', 'C']);
  });

  it('words a call to action and a display host', () => {
    expect(ctaLabel('LEARN_MORE')).toBe('Learn more');
    expect(ctaLabel('Book now')).toBe('Book now');
    expect(displayHost('https://www.example.com/a?b=1')).toBe('example.com');
    expect(displayHost('not a url')).toBeNull();
  });
});
