import { describe, expect, it } from 'vitest';
import { parseAdCopyBlock } from '../ad-copy-block';

const block = (value: unknown) => JSON.stringify(value);

describe('the ad-copy block', () => {
  it('reads a Google search ad: groups in Google order, pins, notes, paths and the landing page', () => {
    const read = parseAdCopyBlock(
      block({
        platform: 'google',
        title: 'Responsive search ad · Cargo Bikes · EN',
        finalUrl: 'https://go.example.com/cargo-bike',
        groups: [
          { type: 'paths', lines: ['cargo-bike', 'delivery'] },
          { type: 'descriptions', lines: ['One bike for the whole family.'] },
          { type: 'Headlines', lines: [{ text: 'Acme Family Cargo Bikes', pin: 1, note: 'brand' }, 'Free Test Ride Today'] },
        ],
      }),
    );
    if (!read.ok) throw new Error(read.reason);
    expect(read.title).toBe('Responsive search ad · Cargo Bikes · EN');
    expect(read.model).toMatchObject({ platform: 'google', preview: 'search', finalUrl: 'https://go.example.com/cargo-bike' });
    expect(read.model.groups.map((group) => [group.kind, group.limit])).toEqual([
      ['headline', 30],
      ['description', 90],
      ['path', 15],
    ]);
    expect(read.model.groups[0].lines[0]).toEqual({ text: 'Acme Family Cargo Bikes', pin: 1, status: 'kept', note: 'brand' });
    expect(read.model.groups[2].lines.map((line) => line.label)).toEqual(['Path 1', 'Path 2']);
  });

  it('reads a Meta feed ad, and gives a Demand Gen headline its 40 characters with no search preview', () => {
    const meta = parseAdCopyBlock(
      block({
        platform: 'meta',
        groups: [
          { type: 'cta', lines: 'Sign up' },
          { type: 'primary text', lines: ['One bike'] },
          { type: 'headline', lines: ['Ride everywhere'] },
        ],
      }),
    );
    if (!meta.ok) throw new Error(meta.reason);
    expect(meta.model.preview).toBe('feed');
    expect(meta.model.groups.map((group) => group.kind)).toEqual(['primaryText', 'metaHeadline', 'cta']);
    const demandGen = parseAdCopyBlock(block({ platform: 'google', format: 'demand gen', groups: [{ type: 'headlines', lines: ['A'] }] }));
    if (!demandGen.ok) throw new Error(demandGen.reason);
    expect(demandGen.model.groups[0].limit).toBe(40);
    expect(demandGen.model.preview).toBeNull();
  });

  it('reads Reels primary text against 44, a Meta button as Meta words it, and line breaks written as \\n', () => {
    const read = parseAdCopyBlock(
      block({
        platform: 'meta',
        format: 'reels',
        groups: [
          { type: 'primary_text', lines: ['Line one.\n\nLine two.'] },
          { type: 'cta', lines: ['SIGN_UP'] },
        ],
      }),
    );
    if (!read.ok) throw new Error(read.reason);
    expect(read.model.groups.map((group) => [group.kind, group.limit, group.lines[0].text])).toEqual([
      ['primaryText', 44, 'Line one.\n\nLine two.'],
      ['cta', null, 'Sign up'],
    ]);
    expect(read.model.preview).toBeNull();
  });

  it('merges two groups of one type into one', () => {
    const read = parseAdCopyBlock(
      block({
        platform: 'google',
        groups: [
          { type: 'headlines', lines: ['A'] },
          { type: 'headline', lines: ['B'] },
        ],
      }),
    );
    expect(read.ok && read.model.groups.map((group) => group.lines.map((line) => line.text))).toEqual([['A', 'B']]);
  });

  it.each([
    ['text that is not JSON', 'Headlines: A, B', 'not JSON'],
    ['a list', '[]', 'not a JSON object'],
    [
      'a network it does not know',
      block({ platform: 'linkedin', groups: [{ type: 'headlines', lines: ['A'] }] }),
      'no platform this view knows (google or meta)',
    ],
    [
      'a format of the other network',
      block({ platform: 'google', format: 'feed', groups: [{ type: 'headlines', lines: ['A'] }] }),
      '"feed" is not a google format',
    ],
    ['no groups', block({ platform: 'google', groups: [] }), 'no groups'],
    [
      'a group of the other network',
      block({ platform: 'google', groups: [{ type: 'primary_text', lines: ['A'] }] }),
      '"primary_text" is not a google group',
    ],
    ['a group without lines', block({ platform: 'google', groups: [{ type: 'headlines', lines: [] }] }), '"headlines" has no lines'],
    ['an empty line', block({ platform: 'google', groups: [{ type: 'headlines', lines: [' '] }] }), 'a line is empty'],
    [
      'a pin past position 3',
      block({ platform: 'google', groups: [{ type: 'headlines', lines: [{ text: 'A', pin: 4 }] }] }),
      'the pin on "A" is not a position this group takes',
    ],
    [
      'a built-in key as a group',
      block({ platform: 'google', groups: [{ type: 'constructor', lines: ['A'] }] }),
      '"constructor" is not a google group',
    ],
    [
      'a built-in key as a format',
      block({ platform: 'google', format: 'constructor', groups: [{ type: 'headlines', lines: ['A'] }] }),
      '"constructor" is not a google format',
    ],
    [
      'a pin outside a search ad',
      block({ platform: 'google', format: 'demand_gen', groups: [{ type: 'headlines', lines: [{ text: 'A', pin: 1 }] }] }),
      'the pin on "A" is not a position this group takes',
    ],
    [
      'display paths outside a search ad',
      block({ platform: 'google', format: 'display', groups: [{ type: 'paths', lines: ['api'] }] }),
      'a display ad has no display paths',
    ],
    [
      'a line break in a Google line',
      block({ platform: 'google', groups: [{ type: 'headlines', lines: ['Cargo\nBikes'] }] }),
      '"Cargo" has a line break, which Google refuses',
    ],
    [
      'a Google sitelinks group',
      block({ platform: 'google', groups: [{ type: 'sitelinks', lines: ['Pricing'] }] }),
      '"sitelinks" is not a google group',
    ],
    [
      'a pin on a path',
      block({ platform: 'google', groups: [{ type: 'paths', lines: [{ text: 'api', pin: 1 }] }] }),
      'the pin on "api" is not a position this group takes',
    ],
  ])('refuses %s, with the reason', (_case, source, reason) => {
    expect(parseAdCopyBlock(source)).toEqual({ ok: false, reason });
  });
});
