import { describe, expect, it } from 'vitest';
import { ownFiles } from '../../own-files';
import { brainMapOf } from '../map';
import { R2BrainStore } from '../r2';
import bothMaps from './both-maps.json';
import { FakeR2 } from './fake-r2';

const storeWith = (files: Record<string, string>) => {
  const bucket = new FakeR2();
  for (const [path, text] of Object.entries(files)) bucket.seed(`ws/w1/brain/${path}`, text);
  return new R2BrainStore({ bucket, workspaceId: 'w1' });
};

describe('brainMapOf', () => {
  it('an empty brain is an empty map, and a starter one: nobody has described the company', async () => {
    expect(await brainMapOf(storeWith({}))).toEqual({
      head: null,
      alwaysLoaded: { bytes: 0 },
      starter: true,
      nodes: [],
      edges: [],
      fileLinks: [],
      textsUnread: false,
      partial: false,
      textsLeftOut: false,
    });
  });

  it('a brain with only a filled company file is no starter one', async () => {
    expect((await brainMapOf(storeWith({ 'knowledge/business/company.md': '# Company\n\nWe sell shoes.\n' }))).starter).toBe(false);
  });

  it('reads open questions, learnings, the starter state and the always-loaded size', async () => {
    const master = '# Madison\n\n## The company\n\nNot filled in yet.\n\n@knowledge/business/company.md\n';
    const company = '# Company\n\n> Template. Fill this in.\n\n## Open questions for staff\n\n- Who buys?\n  And why?\n';
    const map = await brainMapOf(
      storeWith({
        'CLAUDE.md': master,
        'knowledge/business/company.md': company,
        'knowledge/learnings.md': '| 2026-12-01 | ana | Buyers are CFOs | fact | `knowledge/business/company.md` |\n',
        'knowledge/README.md': 'not drawn',
      }),
    );
    expect(map.starter).toBe(true);
    expect(map.alwaysLoaded.bytes).toBe(master.length + company.length);
    const node = map.nodes.find((n) => n.id === 'knowledge/business/company.md');
    expect(node).toMatchObject({ kind: 'core', openQuestions: ['Who buys? And why?'] });
    expect(node?.learnings).toEqual([{ date: '2026-12-01', who: 'ana', learning: 'Buyers are CFOs', kind: 'fact' }]);
    expect(map.nodes.map((n) => n.id)).not.toContain('knowledge/README.md');
    expect(map.nodes.find((n) => n.id === 'knowledge/learnings.md')).toMatchObject({ kind: 'knowledge', group: 'Knowledge' });
  });

  it("draws the brain's skills, and the links to them by path, by `@skills/` and by name", async () => {
    const map = await brainMapOf(
      storeWith({
        'skills/ad-copy/SKILL.md': '---\ntitle: Ad copy\ndescription: Writes ads.\n---\nRead knowledge/icp.md.',
        'skills/ad-copy/examples.md': 'More.',
        'knowledge/icp.md': 'Use @skills/ad-copy, the `ad-copy` skill, and skills/ad-copy/examples.md.',
      }),
    );
    expect(map.nodes.find((n) => n.id === 'skills/ad-copy/SKILL.md')).toMatchObject({
      kind: 'skill',
      title: 'Ad copy',
      ref: 'skills/ad-copy',
      bytes: 'More.'.length + '---\ntitle: Ad copy\ndescription: Writes ads.\n---\nRead knowledge/icp.md.'.length,
    });
    expect(map.nodes.map((n) => n.id)).not.toContain('skills/ad-copy/examples.md');
    expect(map.edges).toEqual([
      { from: 'knowledge/icp.md', to: 'skills/ad-copy/SKILL.md', kind: 'mentions', broken: false },
      { from: 'skills/ad-copy/SKILL.md', to: 'knowledge/icp.md', kind: 'mentions', broken: false },
    ]);
  });

  it('names the links to files that are not on the map, and says when a text was too large to look in', async () => {
    const brain = {
      'knowledge/pricing.md':
        'See knowledge/prices.pdf, assets/logo.png and skills/ads/hooks.csv, or [a list](../assets/Price%20list.PDF#two).',
      'knowledge/README.md': 'Start at knowledge/pricing.md.',
      'knowledge/prices.pdf': '%PDF',
      'assets/logo.png': 'PNG',
      'assets/Price list.PDF': '%PDF',
      'skills/ads/SKILL.md': '# Ads',
      'skills/ads/hooks.csv': 'a',
      'skills/ads/ref/how.md': 'Use [the hooks](\n../hooks.csv "All\nof them").',
    };
    const map = await brainMapOf(storeWith(brain));
    expect(map.fileLinks).toEqual([
      { from: 'knowledge/README.md', to: 'knowledge/pricing.md' },
      { from: 'knowledge/pricing.md', to: 'knowledge/prices.pdf' },
      { from: 'knowledge/pricing.md', to: 'skills/ads/hooks.csv' },
      { from: 'knowledge/pricing.md', to: 'assets/Price list.PDF' },
      { from: 'skills/ads/ref/how.md', to: 'skills/ads/hooks.csv' },
    ]);
    expect(map.edges).toContainEqual({ from: 'knowledge/pricing.md', to: 'assets/logo.png', kind: 'mentions', broken: false });
    expect(map.textsUnread).toBe(false);
    expect((await brainMapOf(storeWith(brain), { readBudget: 10 })).textsUnread).toBe(true);
  });

  it('stays small when a brain repeats a long learning, or names very many paths, and says that some are left out', async () => {
    const notes = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`knowledge/n${i}.md`, 'x']));
    const named = Object.keys(notes)
      .map((path) => `\`${path}\``)
      .join(' ');
    const learnings = `| 2026-12-01 | ana | ${'a'.repeat(450_000)} | fact | ${named} |\n`;
    const folder = `knowledge/${'long-folder-name/'.repeat(20)}`;
    const missing = Object.fromEntries(
      Array.from({ length: 10 }, (_, file) => [
        `${folder}${file}.md`,
        Array.from({ length: 20_000 }, (__, i) => `knowledge/${file}-${i}.a`).join(' '),
      ]),
    );
    const linked = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`${folder}${i}/README.md`, Object.keys(notes).join(' ')]));
    for (const files of [{ ...notes, 'knowledge/learnings.md': learnings }, missing, { ...notes, ...linked }]) {
      const map = await brainMapOf(storeWith(files));
      expect(map.partial).toBe(true);
      expect(JSON.stringify(map).length).toBeLessThan(6_000_000);
      expect(map.nodes.length).toBeGreaterThanOrEqual(10);
    }
  });

  it('counts each link and learning once, and leaves none out within its budget', async () => {
    const files = {
      'knowledge/a.md': '---\ndescription: About a\n---\nknowledge/b.md knowledge/b.md knowledge/c.pdf knowledge/c.pdf',
      'knowledge/b.md': '## Open questions for staff\n- Which b?\n',
      'knowledge/c.pdf': '%PDF',
      'knowledge/learnings.md': '| 2026-12-01 | ana | Short | fact | `knowledge/b.md` |\n',
    };
    const whole = await brainMapOf(storeWith(files));
    const said = [
      ['About a'],
      ['Which b?'],
      ...[...whole.edges, ...(whole.fileLinks ?? [])].map(({ from, to }) => [from, to]),
      ['ana', 'Short', 'fact'],
    ];
    // Each text with its two quotation marks.
    const cost = said.reduce((sum, texts) => sum + 100 + texts.reduce((all, text) => all + text.length + 2, 0), 0);
    expect(whole.partial).toBe(false);
    expect(await brainMapOf(storeWith(files), { saidBudget: cost })).toEqual(whole);
    const less = await brainMapOf(storeWith(files), { saidBudget: cost - 1 });
    expect(less.partial).toBe(true);
    expect(less.nodes.map((n) => n.id)).toEqual(whole.nodes.map((n) => n.id));
  });

  it('has a limit for the texts of its files, in the size of its JSON, and cuts a long title', async () => {
    const texts = (head: string, tail = '') =>
      Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`knowledge/n${i}.md`, `---\n${head}\n---\n${tail}`]));
    const questions = `## Open questions for staff\n${`- ${'\u0001"'.repeat(50)}\n`.repeat(4000)}`;
    for (const [files, partial] of [
      [texts(`title: ${'\u0001'.repeat(400_000)}a${'"'.repeat(1000)}`), false],
      [texts(`title: T\ndescription: ${'d'.repeat(400_000)}`), false],
      [texts('title: T', questions), true],
    ] as const) {
      const map = await brainMapOf(storeWith(files));
      expect(map.partial).toBe(partial);
      expect(JSON.stringify(map).length).toBeLessThan(4_500_000);
      for (const node of map.nodes) expect([node.title.length <= 200, node.description.length <= 1500]).toEqual([true, true]);
    }
    expect((await brainMapOf(storeWith(texts(`title: ${'t'.repeat(300)}`)))).nodes[0]?.title).toBe(`${'t'.repeat(199)}…`);
  });

  it('shows a folder with any name, and the open questions of the first file of a skill that has some', async () => {
    const ask = (question: string) => `## Open questions for staff\n- ${question}\n`;
    const map = await brainMapOf(
      storeWith({
        'knowledge/constructor/a.md': 'x',
        'assets/toString/logo.png': 'PNG',
        'knowledge/data-sources/b.md': 'x',
        'skills/ads/SKILL.md': '# Ads',
        'skills/ads/one.md': ask('First?'),
        'skills/ads/two.md': ask('Second?'),
      }),
    );
    expect(map.nodes.map((node) => [node.id, node.group, node.openQuestions])).toEqual([
      ['knowledge/constructor/a.md', 'Constructor', []],
      ['knowledge/data-sources/b.md', 'Data sources', []],
      ['assets/toString/logo.png', 'ToString', []],
      ['skills/ads/SKILL.md', 'Skills', ['First?']],
    ]);
    const cut = await brainMapOf(storeWith({ 'knowledge/a.md': `---\ntitle: ${'t'.repeat(198)}\u{1F600}abc\n---\n` }));
    expect(cut.nodes[0]?.title).toBe(`${'t'.repeat(198)}…`);
  });

  it('keeps the links between its files when it names very many missing ones', async () => {
    const missing = Array.from({ length: 2000 }, (_, i) => `knowledge/gone-${i}.md`).join(' ');
    const map = await brainMapOf(storeWith({ 'knowledge/a.md': `${missing} knowledge/b.md`, 'knowledge/b.md': 'x' }));
    expect(map.edges.filter((edge) => edge.broken)).toHaveLength(500);
    expect(map.textsLeftOut).toBe(true);
    expect(map.edges).toContainEqual({ from: 'knowledge/a.md', to: 'knowledge/b.md', kind: 'mentions', broken: false });
    expect(map.partial).toBe(true);
  });

  it('keeps its texts whole when it has very many images: their descriptions, links and learnings go last', async () => {
    const folder = 'assets/creatives/spring/';
    const images = Array.from({ length: 5000 }, (_, i) => `${folder}${i}.png`);
    const gone = Array.from({ length: 600 }, (_, i) => `assets/gone-${i}.png`);
    const texts = {
      // The first in the order of the paths: it names all the images before the texts.
      'knowledge/a.md': `---\ndescription: About a\n---\n${[...images, ...gone].join(' ')} knowledge/z.md knowledge/gone.md`,
      ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`knowledge/b${i}.md`, images.join(' ')])),
      'knowledge/z.md': '---\ndescription: About z\n---\nUse the `ads` skill, and assets/brand/colors.md.',
      'knowledge/learnings.md': `| 2026-12-01 | ana | Short | fact | ${images
        .slice(0, 100)
        .map((path) => `\`${path}\``)
        .join(' ')} \`knowledge/z.md\` |\n`,
      'skills/ads/SKILL.md': '---\ndescription: Writes ads.\n---\nRead knowledge/a.md.',
      'assets/brand/colors.md': '---\ndescription: The colours.\n---\n',
      'assets/INDEX.md': images
        .slice(0, 2500)
        .map((path) => `| \`${path}\` | An image | ${'d'.repeat(20)} |`)
        .join('\n'),
    };
    const files = { ...texts, ...Object.fromEntries(images.map((path) => [path, 'PNG'])) };
    const isImage = (path: string) => path.endsWith('.png');
    const map = await brainMapOf(storeWith(files));
    expect(map).toMatchObject({ partial: true, textsLeftOut: false, textsUnread: false });
    expect(map.nodes).toHaveLength(Object.keys(files).length);
    expect(map.edges.filter(({ to }) => !isImage(to))).toEqual([
      { from: 'knowledge/a.md', to: 'knowledge/z.md', kind: 'mentions', broken: false },
      { from: 'knowledge/a.md', to: 'knowledge/gone.md', kind: 'mentions', broken: true },
      { from: 'knowledge/learnings.md', to: 'knowledge/z.md', kind: 'mentions', broken: false },
      { from: 'knowledge/z.md', to: 'assets/brand/colors.md', kind: 'mentions', broken: false },
      { from: 'knowledge/z.md', to: 'skills/ads/SKILL.md', kind: 'mentions', broken: false },
      { from: 'skills/ads/SKILL.md', to: 'knowledge/a.md', kind: 'mentions', broken: false },
    ]);
    const about = Object.fromEntries(map.nodes.map((node) => [node.id, node]));
    expect(
      ['knowledge/a.md', 'knowledge/z.md', 'skills/ads/SKILL.md', 'assets/brand/colors.md'].map((id) => about[id]?.description),
    ).toEqual(['About a', 'About z', 'Writes ads.', 'The colours.']);
    expect(about['knowledge/z.md']?.learnings).toHaveLength(1);
    // With room for the texts only, the images still have their names and nothing more.
    const less = await brainMapOf(storeWith(files), { saidBudget: 2500 });
    expect(less.edges.filter(({ to }) => !isImage(to))).toEqual(map.edges.filter(({ to }) => !isImage(to)));
    expect(less.nodes.find((node) => node.id === 'knowledge/z.md')?.learnings).toHaveLength(1);
    expect(less).toMatchObject({ partial: true, textsLeftOut: false });
    expect(await brainMapOf(storeWith(files), { saidBudget: 300 })).toMatchObject({ partial: true, textsLeftOut: true });
    expect(less.nodes.filter((node) => isImage(node.id) && (node.description || node.learnings.length > 0)).length).toBeLessThan(10);
  });

  it('stops to look links up after very many of them', async () => {
    const folder = `knowledge/${'long-folder-name/'.repeat(40)}`;
    const files = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`${folder}${i}.md`, '](a)'.repeat(100_000)]));
    const started = performance.now();
    const map = await brainMapOf(storeWith(files));
    // Only links that the map does not draw.
    expect(map).toMatchObject({ edges: [], fileLinks: [], partial: true, textsLeftOut: false });
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('is quick on a text that is made to be slow to look through', async () => {
    const n = 400_000;
    const started = performance.now();
    for (const text of [
      `](${' '.repeat(n)}x`,
      `](${' '.repeat(9000)}x`.repeat(50),
      `knowledge/${'.'.repeat(n)}a`,
      `${'a-'.repeat(n / 2)}x`,
    ])
      await brainMapOf(storeWith({ 'knowledge/x.md': text }));
    // Each one took minutes when a pattern started again at each character.
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('opens a brain with more text than one request reads: each file is there and can be read, and the map says that texts are left out', async () => {
    const MB = 1024 * 1024;
    const text = `# Note\n\n${'word '.repeat(80_000)}`;
    const files: Record<string, string> = { 'CLAUDE.md': 'Read knowledge/n0.md first.' };
    for (let i = 0; i < 25; i += 1) files[`knowledge/n${i}.md`] = text;
    const store = storeWith(files);
    let bytes = 0;
    const map = await brainMapOf({
      list: () => store.list(),
      getAtMost: async (path, most) => {
        const data = await store.getAtMost(path, most);
        if (data instanceof Uint8Array) bytes += data.length;
        return data;
      },
    });
    expect(text.length * 25).toBeGreaterThan(9 * MB);
    expect(bytes).toBeGreaterThan(5 * MB);
    expect(bytes).toBeLessThanOrEqual(6 * MB);
    expect(map.textsUnread).toBe(true);
    expect(map.nodes.map(({ id }) => id).toSorted()).toEqual(Object.keys(files).toSorted());
    expect(map.edges).toContainEqual(expect.objectContaining({ to: 'knowledge/n0.md', broken: false }));
  });

  it('calls no brain an example because its CLAUDE.md is too large to read', async () => {
    expect((await brainMapOf(storeWith({ 'CLAUDE.md': 'x'.repeat(600 * 1024) }))).starter).toBe(false);
    expect((await brainMapOf(storeWith({ 'CLAUDE.md': '' }))).starter).toBe(true);
  });

  it('reads no more text than its budget, CLAUDE.md first; past it a file counts by its size only', async () => {
    const files = storeWith({
      'CLAUDE.md': '@knowledge/a.md\n',
      'knowledge/a.md': '---\ntitle: A\n---\n' + 'x'.repeat(100),
      'knowledge/b.md': '---\ntitle: B\n---\n',
      'notes/other.md': 'not read',
    });
    const reads: string[] = [];
    const get = files.getAtMost.bind(files);
    files.getAtMost = async (path: string, maxBytes: number) => (reads.push(path), get(path, maxBytes));
    const map = await brainMapOf(files, { readBudget: 40 });
    expect(reads).toEqual(['CLAUDE.md', 'knowledge/b.md']);
    expect(map.nodes.find((n) => n.id === 'knowledge/a.md')).toMatchObject({ title: 'A', bytes: 117 });
    expect(map.nodes.find((n) => n.id === 'knowledge/b.md')).toMatchObject({ title: 'B' });
  });

  it("reads madison-agentd's `.claude/skills/` paths as the brain's skills, in mentions and in learnings", async () => {
    const map = await brainMapOf(
      storeWith({
        'skills/ad-copy/SKILL.md': '---\ntitle: Ad copy\n---\nWrites ads.',
        'knowledge/icp.md': 'See .claude/skills/ad-copy/SKILL.md.',
        'knowledge/learnings.md':
          '| date | who | learning | kind | recorded in |\n|---|---|---|---|---|\n| 2026-12-01 | Mia | Short hooks win | rule | `.claude/skills/ad-copy/SKILL.md` |\n',
      }),
    );
    expect(map.edges).toContainEqual({ from: 'knowledge/icp.md', to: 'skills/ad-copy/SKILL.md', kind: 'mentions', broken: false });
    expect(map.nodes.find((n) => n.id === 'skills/ad-copy/SKILL.md')?.learnings).toEqual([
      { date: '2026-12-01', who: 'Mia', learning: 'Short hooks win', kind: 'rule' },
    ]);
  });
});

describe("brainMapOf with Madison's own files", () => {
  const OWN = new Map([
    ['CLAUDE.md', '# Madison\n\n## The company\n\nNot filled in yet.\n\n@knowledge/guidelines.md\n@knowledge/business/company.md\n'],
    ['knowledge/guidelines.md', '---\ntitle: Guidelines\ndescription: How to work.\n---\nUse the `ad-copy` skill. See knowledge/icp.md.'],
    ['skills/ad-copy/SKILL.md', '---\ntitle: Ad copy\ndescription: Writes ads.\n---\nRead .claude/skills/charts/SKILL.md.'],
    ['skills/charts/SKILL.md', '---\ntitle: Charts\n---\nDraws.'],
  ]);
  const ownIds = (map: Awaited<ReturnType<typeof brainMapOf>>) => map.nodes.filter((node) => node.own).map((node) => node.id);

  it('an empty brain shows them with their links, and is still a starter one', async () => {
    const map = await brainMapOf(storeWith({}), { own: OWN });
    expect(ownIds(map)).toEqual([...OWN.keys()]);
    expect(map.nodes).toHaveLength(OWN.size);
    expect(map.starter).toBe(true);
    // No link to a file that the company has not written yet.
    expect(map.edges).toEqual([
      { from: 'CLAUDE.md', to: 'knowledge/guidelines.md', kind: 'imports', broken: false },
      { from: 'knowledge/guidelines.md', to: 'skills/ad-copy/SKILL.md', kind: 'mentions', broken: false },
      { from: 'skills/ad-copy/SKILL.md', to: 'skills/charts/SKILL.md', kind: 'mentions', broken: false },
    ]);
    expect(map).toMatchObject({ fileLinks: [], textsUnread: false, partial: false });
  });

  it("the company's file takes the place of the one with the same path, and links go both ways", async () => {
    const map = await brainMapOf(
      storeWith({
        'knowledge/guidelines.md': '---\ntitle: Our guidelines\n---\nUse the `charts` skill, and knowledge/gone.md.',
        'knowledge/icp.md': 'Who buys.',
        // A folder where Madison has a file, and a company file beside Madison's own in the folder of a skill.
        'skills/charts/SKILL.md/notes.md': 'x',
        'skills/ad-copy/hooks.md': 'Read knowledge/icp.md.',
      }),
      { own: OWN },
    );
    expect(map.nodes.filter((node) => node.id === 'knowledge/guidelines.md')).toMatchObject([{ title: 'Our guidelines' }]);
    expect(ownIds(map)).toEqual(['CLAUDE.md']);
    expect(map.nodes.map((node) => node.id)).not.toContain('skills/charts/SKILL.md');
    expect(map.edges).toContainEqual({ from: 'CLAUDE.md', to: 'knowledge/guidelines.md', kind: 'imports', broken: false });
    expect(map.edges).toContainEqual({ from: 'knowledge/guidelines.md', to: 'knowledge/gone.md', kind: 'mentions', broken: true });
    expect(map.edges).toContainEqual({ from: 'skills/ad-copy/SKILL.md', to: 'knowledge/icp.md', kind: 'mentions', broken: false });
  });

  it("a company file in the folder of Madison's own skill makes no broken link of Madison's text, and its own are seen", async () => {
    const own = new Map([
      ...OWN,
      ['skills/ad-copy/SKILL.md', '---\ntitle: Ad copy\ndescription: Writes ads.\n---\nRead knowledge/products/shoe.md.'],
    ]);
    const files = { 'skills/ad-copy/notes.md': 'Our words. See knowledge/gone.md.' };
    const map = await brainMapOf(storeWith(files), { own });
    expect(map.nodes.find((node) => node.id === 'skills/ad-copy/SKILL.md')?.own).toBeUndefined();
    expect(map.edges.filter((edge) => edge.broken)).toEqual([
      { from: 'skills/ad-copy/SKILL.md', to: 'knowledge/gone.md', kind: 'mentions', broken: true },
    ]);
    // Madison's text still counts for no limit.
    const full = await brainMapOf(storeWith({ 'skills/ad-copy/notes.md': 'Our words.' }), { own, saidBudget: 0 });
    expect(full.partial).toBe(false);
    expect(full.nodes.find((node) => node.id === 'skills/ad-copy/SKILL.md')).toMatchObject({ description: 'Writes ads.' });
  });

  it("they count for no limit, and the company's brain is not called unread, partial or described because of them", async () => {
    const files = { 'CLAUDE.md': '# Us\n\n## The company\n\nWe sell shoes.\n', 'knowledge/icp.md': 'See knowledge/guidelines.md.' };
    const map = await brainMapOf(storeWith(files), { own: OWN, saidBudget: 400, readBudget: 200 });
    expect(map).toMatchObject({ partial: false, textsUnread: false, starter: false });
    expect(map.nodes.find((node) => node.id === 'skills/ad-copy/SKILL.md')).toMatchObject({ description: 'Writes ads.' });
    expect(map.fileLinks).toEqual([]);
    // Past the limit, the company's links are left out, and Madison's are not.
    const full = await brainMapOf(storeWith(files), { own: OWN, saidBudget: 0 });
    expect(full.partial).toBe(true);
    expect(full.edges).toEqual([
      { from: 'knowledge/guidelines.md', to: 'knowledge/icp.md', kind: 'mentions', broken: false },
      { from: 'knowledge/guidelines.md', to: 'skills/ad-copy/SKILL.md', kind: 'mentions', broken: false },
      { from: 'skills/ad-copy/SKILL.md', to: 'skills/charts/SKILL.md', kind: 'mentions', broken: false },
    ]);
  });

  it('the real ones: the master prompt, the guidelines, the platforms, the data sources and the skills, each with its text', async () => {
    const own = await ownFiles();
    const map = await brainMapOf(storeWith({}), { own });
    const ids = ownIds(map);
    expect(ids).toEqual(
      expect.arrayContaining([
        'CLAUDE.md',
        'knowledge/guidelines.md',
        'knowledge/platforms/google-ads.md',
        'knowledge/data-sources/meta-ads.md',
        'skills/ad-copy/SKILL.md',
      ]),
    );
    expect(ids).toHaveLength(map.nodes.length);
    for (const id of ids) expect(own.get(id)).toBeTruthy();
    expect(map.starter).toBe(true);
    expect(map.edges.length).toBeGreaterThan(20);
    expect(map.edges.filter((edge) => edge.broken)).toEqual([]);
  });

  // both-maps.json holds one brain and its missing files for this map and for the one of a self-hosted Madison
  // (apps/server/test/overlay.test.ts).
  it('draws the same missing files as a self-hosted Madison: the ones that a text of the company names', async () => {
    const { edges } = await brainMapOf(storeWith(bothMaps.company), { own: await ownFiles() });
    const missing = edges.filter((edge) => edge.broken).map(({ from, to }) => `${from} > ${to}`);
    expect(missing.toSorted()).toEqual(bothMaps.missing);
  });
});
