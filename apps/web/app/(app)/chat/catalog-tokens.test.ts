import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatCatalog } from '@madison/core/madison';
import { applyPick, EMPTY_CATALOG, findTrigger, matchCatalog, segmentDraft, splitTokens, type DraftPill } from './catalog-tokens';

const CATALOG: ChatCatalog = {
  commands: [
    {
      name: 'keyword-audit',
      kind: 'skill',
      title: 'Keyword audit',
      description: 'Judge every keyword and search term.',
      hint: null,
      group: 'Analyse',
    },
    { name: 'render_chart', kind: 'tool', title: 'Chart', description: 'Draw a chart in the chat.', hint: null, group: 'Tools' },
    {
      name: 'google-ads-headlines',
      kind: 'skill',
      title: 'Google Ads headlines',
      description: 'Write responsive search ad headlines.',
      hint: 'landing page or campaign',
      group: 'Write',
    },
    {
      name: 'meta-ad-copy',
      kind: 'skill',
      title: 'Meta ad copy',
      description: 'Primary text and headlines for Meta ads.',
      hint: null,
      group: 'Write',
    },
  ],
  references: [
    {
      ref: 'assets/brand/colors.md',
      kind: 'asset',
      title: 'Brand colours',
      description: 'Palette and usage.',
      group: 'Brand',
      mediaType: 'text/markdown',
    },
    { ref: 'assets/brand/logo.svg', kind: 'asset', title: 'Logo', description: '', group: 'Brand', mediaType: 'image/svg+xml' },
    {
      ref: 'knowledge/business/icp.md',
      kind: 'knowledge',
      title: 'ICP',
      description: 'Who Acme sells to.',
      group: 'Business',
      mediaType: null,
    },
    {
      ref: 'skills/google-ads-headlines',
      kind: 'skill',
      title: 'Google Ads headlines',
      description: 'Write responsive search ad headlines.',
      group: 'Skills',
      mediaType: null,
    },
    {
      ref: 'products/gravel-bikes',
      kind: 'product',
      title: 'Gravel bikes',
      description: 'Bikes for long gravel rides.',
      group: 'Products',
      mediaType: null,
    },
  ],
};

const ALERT_ID = '65f1a2b3c0ffee0000000001';
const record = ({
  kind,
  group,
  n,
  title = `${group} ${n}`,
}: {
  kind: string;
  group: string;
  n: number;
  title?: string;
}): ChatCatalog['references'][number] => ({
  ref: `${kind}/65f0000000000000000${String(n).padStart(5, '0')}`,
  kind,
  title,
  description: 'Google · Mon 9 Nov, 08:05',
  group,
  mediaType: null,
});
const many = ({ kind, group, count }: { kind: string; group: string; count: number }) =>
  Array.from({ length: count }, (_, index) => record({ kind, group, n: index + 1 }));

const triggerAt = (text: string, caret = text.length) => findTrigger({ text, caret });
const tokens = (text: string, catalog = CATALOG) =>
  splitTokens({ text, catalog })
    .filter((part) => part.entry)
    .map((part) => part.text);

describe('findTrigger', () => {
  it('reads a command at the start of the text or after whitespace, anywhere in the message', () => {
    expect(triggerAt('/')).toEqual({ kind: 'command', start: 0, query: '' });
    expect(triggerAt('/goo')).toEqual({ kind: 'command', start: 0, query: 'goo' });
    expect(triggerAt('Routine scope\n- Dates: last week\n\n  /key')).toEqual({ kind: 'command', start: 36, query: 'key' });
    expect(triggerAt('see /key')).toEqual({ kind: 'command', start: 4, query: 'key' });
    expect(triggerAt('/keyword-audit then /ch')).toEqual({ kind: 'command', start: 20, query: 'ch' });
  });
  it('reads no command inside a word, nor once the command is followed by a space', () => {
    expect(triggerAt('spend w/')).toBeNull();
    expect(triggerAt('/keyword-audit ')).toBeNull();
  });
  it('reads a reference at the start or after whitespace, and not inside an email', () => {
    expect(triggerAt('@')).toEqual({ kind: 'reference', start: 0, query: '' });
    expect(triggerAt('use @assets/br')).toEqual({ kind: 'reference', start: 4, query: 'assets/br' });
    expect(triggerAt('first line\n@log')).toEqual({ kind: 'reference', start: 11, query: 'log' });
    expect(triggerAt('mia@example')).toBeNull();
  });
  it('reads the token the caret is in, not one further along the text', () => {
    expect(triggerAt('/goo and @logo', 4)).toEqual({ kind: 'command', start: 0, query: 'goo' });
    expect(triggerAt('/goo and @logo', 7)).toBeNull();
  });
  it('reads a reference typed after a command on the same line', () => {
    expect(triggerAt('/keyword-audit @ic')).toEqual({ kind: 'reference', start: 15, query: 'ic' });
  });
});

describe('matchCatalog', () => {
  const titles = (text: string) => matchCatalog({ catalog: CATALOG, trigger: triggerAt(text)! }).map((entry) => entry.title);

  it("lists every command for a bare slash in the catalog's order, and every reference for a bare @ with products first, then skills, then the other groups by name", () => {
    expect(titles('/')).toEqual(['Keyword audit', 'Chart', 'Google Ads headlines', 'Meta ad copy']);
    expect(titles('@')).toEqual(['Gravel bikes', 'Google Ads headlines', 'Brand colours', 'Logo', 'ICP']);
  });
  it('keeps products ahead in the @ menu even when another group matches the query more closely', () => {
    expect(titles('@lo')).toEqual(['Gravel bikes', 'Logo', 'Brand colours']);
    expect(titles('@grave')).toEqual(['Gravel bikes']);
  });
  it('lists an entry of a kind this app does not know yet, as it is', () => {
    const catalog: ChatCatalog = {
      commands: [],
      references: [
        { ref: 'campaigns/bike-bags', kind: 'campaign', title: 'Bike bags', description: '', group: 'Campaigns', mediaType: null },
      ],
    };
    expect(matchCatalog({ catalog, trigger: triggerAt('@bike-')! })).toEqual([
      { token: '@campaigns/bike-bags', kind: 'campaign', title: 'Bike bags', description: '', group: 'Campaigns', mediaType: null },
    ]);
  });
  it('orders the @ groups Products, Skills, Alerts, Reports, Signals, Changes, then the rest by name', () => {
    const records = [
      record({ kind: 'change', group: 'Changes', n: 1 }),
      record({ kind: 'digest', group: 'Digests', n: 2 }),
      record({ kind: 'signal', group: 'Signals', n: 4 }),
      record({ kind: 'report', group: 'Reports', n: 5 }),
      record({ kind: 'alert', group: 'Alerts', n: 6 }),
    ];
    const catalog: ChatCatalog = { commands: [], references: [...records, ...CATALOG.references] };
    const groups = matchCatalog({ catalog, trigger: triggerAt('@')! }).map((entry) => entry.group);
    expect([...new Set(groups)]).toEqual(['Products', 'Skills', 'Alerts', 'Reports', 'Signals', 'Changes', 'Brand', 'Business', 'Digests']);
  });
  it('finds a record by its title, its platform or its date, and inserts its token', () => {
    const catalog: ChatCatalog = {
      commands: [],
      references: [record({ kind: 'alert', group: 'Alerts', n: 1, title: 'Bike bags is overspending' }), ...CATALOG.references],
    };
    expect(matchCatalog({ catalog, trigger: triggerAt('@oversp')! }).map((entry) => entry.token)).toEqual([
      '@alert/65f000000000000000000001',
    ]);
    expect(matchCatalog({ catalog, trigger: triggerAt('@google')! }).map((entry) => entry.title)).toEqual([
      'Google Ads headlines',
      'Bike bags is overspending',
    ]);
    expect(matchCatalog({ catalog, trigger: triggerAt('@nov')! }).map((entry) => entry.title)).toEqual(['Bike bags is overspending']);
  });
  it('matches the name, the title and the description, whatever the case, the closest group first', () => {
    expect(titles('/Meta')).toEqual(['Meta ad copy']);
    expect(titles('/ad')).toEqual(['Google Ads headlines', 'Meta ad copy']);
    expect(titles('/chart')).toEqual(['Chart']);
    expect(titles('/search')).toEqual(['Keyword audit', 'Google Ads headlines']);
    expect(titles('@logo')).toEqual(['Logo']);
    expect(titles('@colors')).toEqual(['Brand colours']);
    expect(titles('@sells')).toEqual(['ICP']);
  });
  it('matches nothing for a path or a word the catalog does not hold', () => {
    expect(titles('/usr/bin')).toEqual([]);
    expect(titles('@nobody')).toEqual([]);
  });
  it('carries the token to insert and the kind of each entry', () => {
    const [first] = matchCatalog({ catalog: CATALOG, trigger: triggerAt('/google')! });
    expect(first).toMatchObject({ token: '/google-ads-headlines', kind: 'skill', group: 'Write' });
    const [logo] = matchCatalog({ catalog: CATALOG, trigger: triggerAt('@logo')! });
    expect(logo).toMatchObject({ token: '@assets/brand/logo.svg', kind: 'asset', mediaType: 'image/svg+xml' });
  });
});

describe('matchCatalog row cap', () => {
  const countByGroup = (catalog: ChatCatalog, text = '@') => {
    const counts: Record<string, number> = {};
    for (const entry of matchCatalog({ catalog, trigger: triggerAt(text)! })) counts[entry.group] = (counts[entry.group] ?? 0) + 1;
    return counts;
  };

  it('shows everything while it fits in 50 rows', () => {
    const catalog: ChatCatalog = {
      commands: [],
      references: [...many({ kind: 'product', group: 'Products', count: 30 }), ...many({ kind: 'alert', group: 'Alerts', count: 15 })],
    };
    expect(countByGroup(catalog)).toEqual({ Products: 30, Alerts: 15 });
  });
  it('gives every group an equal share of the 50 rows, so a long first group does not empty the menu of the records after it', () => {
    const catalog: ChatCatalog = {
      commands: [],
      references: [
        ...many({ kind: 'product', group: 'Products', count: 60 }),
        ...many({ kind: 'skill', group: 'Skills', count: 40 }),
        ...many({ kind: 'alert', group: 'Alerts', count: 15 }),
        ...many({ kind: 'report', group: 'Reports', count: 15 }),
        ...many({ kind: 'change', group: 'Changes', count: 15 }),
      ],
    };
    expect(countByGroup(catalog)).toEqual({ Products: 10, Skills: 10, Alerts: 10, Reports: 10, Changes: 10 });
  });
  it('hands the rows a short group leaves over to the others, earlier groups first', () => {
    const catalog: ChatCatalog = {
      commands: [],
      references: [
        ...many({ kind: 'product', group: 'Products', count: 60 }),
        ...many({ kind: 'alert', group: 'Alerts', count: 15 }),
        ...many({ kind: 'signal', group: 'Signals', count: 3 }),
        ...many({ kind: 'change', group: 'Changes', count: 15 }),
      ],
    };
    expect(countByGroup(catalog)).toEqual({ Products: 17, Alerts: 15, Signals: 3, Changes: 15 });
  });
  it("keeps each group's first rows, and shares the rows the same way once a query narrows the groups", () => {
    const catalog: ChatCatalog = {
      commands: [],
      references: [...many({ kind: 'product', group: 'Products', count: 60 }), ...many({ kind: 'alert', group: 'Alerts', count: 15 })],
    };
    const shown = matchCatalog({ catalog, trigger: triggerAt('@')! });
    expect(shown.slice(0, 2).map((entry) => entry.title)).toEqual(['Products 1', 'Products 2']);
    expect(shown.at(-1)?.title).toBe('Alerts 15');
    expect(countByGroup(catalog, '@google')).toEqual({ Products: 35, Alerts: 15 });
  });
  it('caps the / menu at 50 rows as well', () => {
    const commands = Array.from({ length: 70 }, (_, index) => ({
      name: `skill-${index}`,
      kind: 'skill',
      title: `Skill ${index}`,
      description: '',
      hint: null,
      group: index < 60 ? 'Write' : 'Analyse',
    }));
    const shown = matchCatalog({ catalog: { commands, references: [] }, trigger: triggerAt('/')! });
    expect(shown).toHaveLength(50);
    expect(shown.filter((entry) => entry.group === 'Analyse')).toHaveLength(10);
  });
});

describe('applyPick', () => {
  const pick = (text: string, caret: number, token: string) => applyPick({ text, trigger: findTrigger({ text, caret })!, token });

  it('replaces the typed part with the token and one space, and puts the caret after it', () => {
    expect(pick('/goo', 4, '/google-ads-headlines')).toEqual({ text: '/google-ads-headlines ', caret: 22 });
    expect(pick('compare with @lo', 16, '@assets/brand/logo.svg')).toEqual({ text: 'compare with @assets/brand/logo.svg ', caret: 36 });
  });
  it('replaces the whole token when the caret is inside it, and keeps the text after it', () => {
    expect(pick('use @logo in the ad', 6, '@assets/brand/logo.svg')).toEqual({ text: 'use @assets/brand/logo.svg in the ad', caret: 27 });
  });
  it('picks a command on a later line without touching the lines above', () => {
    expect(pick('Weekly check\n/key', 17, '/keyword-audit')).toEqual({ text: 'Weekly check\n/keyword-audit ', caret: 28 });
  });
});

describe('splitTokens', () => {
  it("cuts out a record token the catalog does not list, an old message's or a keyword item's, named by its kind and the start of its id", () => {
    const parts = splitTokens({ text: `Why did @alert/${ALERT_ID} fire, and @keyword/65f0000000000000000000a1.`, catalog: EMPTY_CATALOG });
    expect(parts.map((part) => [part.text, part.entry?.title ?? null, part.entry?.kind ?? null])).toEqual([
      ['Why did ', null, null],
      [`@alert/${ALERT_ID}`, 'Alert 65f1a2b3', 'alert'],
      [' fire, and ', null, null],
      ['@keyword/65f0000000000000000000a1', 'Keyword 65f00000', 'keyword'],
      ['.', null, null],
    ]);
  });
  it('names a record the catalog lists by its title', () => {
    const catalog: ChatCatalog = {
      commands: [],
      references: [
        {
          ref: `alert/${ALERT_ID}`,
          kind: 'alert',
          title: 'Bike bags is overspending',
          description: 'Google · Mon 9 Nov, 08:05',
          group: 'Alerts',
          mediaType: null,
        },
      ],
    };
    const [part] = splitTokens({ text: `@alert/${ALERT_ID}`, catalog });
    expect(part.entry).toMatchObject({ title: 'Bike bags is overspending' });
  });
  it('leaves alone a reference that only looks like a record: an unknown kind, a short id, an email', () => {
    expect(tokens(`@campaign/${ALERT_ID} @alert/65f1a2b3 mia@alert/${ALERT_ID}`, EMPTY_CATALOG)).toEqual([]);
  });
  it('leaves text alone without a catalog, and when it names nothing the catalog holds', () => {
    expect(splitTokens({ text: '/keyword-audit @assets/brand/logo.svg', catalog: EMPTY_CATALOG })).toEqual([
      { text: '/keyword-audit @assets/brand/logo.svg', entry: null },
    ]);
    expect(splitTokens({ text: 'mail mia@example.com about /etc/hosts', catalog: CATALOG })).toEqual([
      { text: 'mail mia@example.com about /etc/hosts', entry: null },
    ]);
  });
  it('finds catalog commands and references at the start or after whitespace, several per message', () => {
    expect(tokens('/keyword-audit for Bike bags with @knowledge/business/icp.md')).toEqual([
      '/keyword-audit',
      '@knowledge/business/icp.md',
    ]);
    expect(tokens('Routine scope\n- Dates: last week\n\n  /keyword-audit\n/render_chart spend')).toEqual([
      '/keyword-audit',
      '/render_chart',
    ]);
    expect(tokens('run /keyword-audit, then /render_chart of spend')).toEqual(['/render_chart']);
    expect(tokens('run /keyword-audit then /render_chart')).toEqual(['/keyword-audit', '/render_chart']);
  });
  it('finds a product named after a command, as in "/keyword-audit @products/gravel-bikes"', () => {
    const parts = splitTokens({ text: '/keyword-audit @products/gravel-bikes', catalog: CATALOG });
    expect(parts.map((part) => [part.text, part.entry?.kind ?? null, part.entry?.title ?? null])).toEqual([
      ['/keyword-audit', 'skill', 'Keyword audit'],
      [' ', null, null],
      ['@products/gravel-bikes', 'product', 'Gravel bikes'],
    ]);
  });
  it('keeps every character of the text, in order', () => {
    const text = 'Routine scope\n\n/keyword-audit with @assets/brand/logo.svg, then stop';
    expect(
      splitTokens({ text, catalog: CATALOG })
        .map((part) => part.text)
        .join(''),
    ).toBe(text);
  });
  it('leaves out the punctuation after a reference, and a command inside a word or a path', () => {
    expect(tokens('Use (@assets/brand/colors.md) and @assets/brand/logo.svg.')).toEqual(['@assets/brand/logo.svg']);
    expect(tokens('see @assets/brand/colors.md: then run /keyword-audit')).toEqual(['@assets/brand/colors.md', '/keyword-audit']);
    expect(tokens('see https://x.com/keyword-audit and w/keyword-audit')).toEqual([]);
    expect(tokens('/keyword-auditor')).toEqual([]);
  });
});

describe('segmentDraft', () => {
  const shown = ({ text, caret, pills = [] }: { text: string; caret: number | null; pills?: DraftPill[] }) =>
    segmentDraft({ text, catalog: CATALOG, caret, pills }).map((part) => (part.entry ? `[${part.text}]` : part.text));

  it('keeps a token as text while the caret is inside it or right after it, since a longer name may follow', () => {
    expect(shown({ text: '/keyword-audit', caret: 14 })).toEqual(['/keyword-audit']);
    expect(shown({ text: '/keyword-audit', caret: 5 })).toEqual(['/keyword-audit']);
    expect(shown({ text: 'see @products/gravel-bikes', caret: 26 })).toEqual(['see @products/gravel-bikes']);
  });
  it('makes it a pill once the caret has left it: after the space that follows, or before its first character', () => {
    expect(shown({ text: '/keyword-audit ', caret: 15 })).toEqual(['[/keyword-audit]', ' ']);
    expect(shown({ text: '/keyword-audit', caret: 0 })).toEqual(['[/keyword-audit]']);
    expect(shown({ text: '/keyword-audit for @products/gravel-bikes', caret: 18 })).toEqual([
      '[/keyword-audit]',
      ' for ',
      '[@products/gravel-bikes]',
    ]);
  });
  it('makes every token a pill when nothing is being typed: a value set from outside, a field without focus', () => {
    expect(shown({ text: 'Routine scope\n\n/keyword-audit against @assets/brand/colors.md', caret: null })).toEqual([
      'Routine scope\n\n',
      '[/keyword-audit]',
      ' against ',
      '[@assets/brand/colors.md]',
    ]);
  });
  it('leaves a token that is already a pill a pill, also with the caret right after it', () => {
    expect(shown({ text: 'see @products/gravel-bikes', caret: 26, pills: [{ start: 4, token: '@products/gravel-bikes' }] })).toEqual([
      'see ',
      '[@products/gravel-bikes]',
    ]);
  });
  it('does not take a pill of another name or another place for it', () => {
    expect(shown({ text: '/keyword-audit', caret: 14, pills: [{ start: 0, token: '/keyword' }] })).toEqual(['/keyword-audit']);
    expect(shown({ text: 'x /keyword-audit', caret: 16, pills: [{ start: 0, token: '/keyword-audit' }] })).toEqual(['x /keyword-audit']);
  });
  it('keeps a pill for a record the catalog does not list, and the punctuation after a reference as text', () => {
    expect(shown({ text: `why @alert/${ALERT_ID}, then?`, caret: null })).toEqual(['why ', `[@alert/${ALERT_ID}]`, ', then?']);
  });
  it('joins what is not a pill into one run of text, and shows nothing for an empty draft', () => {
    expect(shown({ text: 'spend w/e on /etc/hosts and mia@example.com', caret: null })).toEqual([
      'spend w/e on /etc/hosts and mia@example.com',
    ]);
    expect(shown({ text: '', caret: 0 })).toEqual([]);
  });
  it('gives the text back unchanged when its parts are joined', () => {
    const text = `  /meta-ad-copy for @products/gravel-bikes.\n@alert/${ALERT_ID} `;
    for (const caret of [null, 0, 15, text.length])
      expect(
        segmentDraft({ text, catalog: CATALOG, caret, pills: [] })
          .map((part) => part.text)
          .join(''),
      ).toBe(text);
  });
});

describe('the moment of a record', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is in the clock of the person who looks, and names the zone where the ad account has another', () => {
    vi.stubEnv('TZ', 'America/New_York');
    const alert = {
      ref: 'alert/65f0000000000000000000ab',
      kind: 'alert',
      title: 'Bike bags is overspending',
      description: 'Google',
      group: 'Alerts',
      mediaType: null,
      at: '2026-10-14T09:00:00.000Z',
      timeZone: 'Europe/Madrid',
    };
    const found = matchCatalog({ catalog: { commands: [], references: [alert] }, trigger: findTrigger({ text: '@bike', caret: 5 })! });

    expect(JSON.stringify(found)).toContain('Google · Wed 14 Oct, 05:00 GMT-4');
  });
});
