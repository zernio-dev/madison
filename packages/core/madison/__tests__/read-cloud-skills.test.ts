import { afterEach, describe, expect, it, vi } from 'vitest';

import { setCloudBrainStore } from '../brain/store';
import type { BrainStore } from '../brain/store/types';
import { readChatCatalog } from '../chat/read-catalog';
import { readCloudSkills } from '../chat/read-cloud-skills';

const h = vi.hoisted(() => ({ readAgentCatalog: vi.fn() }));
vi.mock('../services/agent-client', async (actual) => ({ ...(await actual<object>()), readAgentCatalog: h.readAgentCatalog }));
vi.mock('../chat/list-record-references', () => ({ listRecordReferences: async () => [] }));
vi.mock('../chat/agent-backend', async (actual) => ({ ...(await actual<object>()), chatsInCloud: () => true }));

const store = (files: Record<string, string>) =>
  ({
    tree: async () => ({
      children: Object.keys(files).map((path) => ({ name: path.split('/').at(-1)!, path, type: 'file' as const, size: 1 })),
      truncated: false,
    }),
    getStart: async (path: string, bytes: number) => new TextEncoder().encode(files[path]!).slice(0, bytes),
    list: async () => new Map(Object.entries(files).map(([path, text]) => [path, { path, size: text.length }])),
    getAtMost: async (path: string) => new TextEncoder().encode(files[path]!),
  }) as unknown as BrainStore;

describe('readCloudSkills', () => {
  afterEach(() => setCloudBrainStore(null));

  it("lists Madison's skills, and the workspace's own over them", async () => {
    setCloudBrainStore(async () =>
      store({
        'skills/weekly-review/SKILL.md': '---\ntitle: Our Monday review\ngroup: Monitor\ndescription: The way we do it. And more.\n---\n',
        'skills/own-skill/SKILL.md': '---\ndescription: Only here\n---\n',
        // Madison ships one of this name: hidden by the workspace, neither shows.
        'skills/ad-copy/SKILL.md': '---\nuser-invocable: false\n---\n',
        'skills/hidden/SKILL.md': '---\nuser-invocable: false\n---\n',
        'knowledge/business/company.md': 'x',
      }),
    );
    const skills = await readCloudSkills(vi.fn());
    const names = skills.map((skill) => skill.name);
    expect(names).toContain('company-brain');
    expect(names).toContain('own-skill');
    expect(names).toContain('charts');
    expect(names).not.toContain('hidden');
    expect(names).not.toContain('ad-copy');
    expect(new Set(names).size).toBe(names.length);
    expect(skills.find((skill) => skill.name === 'weekly-review')).toMatchObject({
      title: 'Our Monday review',
      description: 'The way we do it.',
      kind: 'skill',
    });
    expect(skills.find((skill) => skill.name === 'own-skill')).toMatchObject({ title: 'Own skill', group: 'Skills', hint: null });
  });

  it('reads only the start of each file, with one budget for all, and cuts long texts', async () => {
    const long = 'é'.repeat(100_000);
    const files = Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [
        `skills/s${i}/SKILL.md`,
        `---\ntitle: ${'t'.repeat(500)}\nargument-hint: ${'h'.repeat(500)}\ngroup: ${'g'.repeat(500)}\ndescription: ${'d'.repeat(500)}\n---\n${long}`,
      ]),
    );
    const brain = store(files);
    const reads: number[] = [];
    setCloudBrainStore(async () => ({ ...brain, getStart: (path, bytes) => (reads.push(bytes), brain.getStart!(path, bytes)) }));
    const own = (await readCloudSkills(vi.fn())).filter(({ name }) => /^s\d+$/.test(name));
    expect(own).toHaveLength(40);
    expect(reads).toHaveLength(40);
    expect(reads.reduce((sum, bytes) => sum + bytes, 0)).toBeLessThanOrEqual(1024 * 1024);
    for (const { title, hint, group, description } of own)
      expect([title, hint!, group, description].map((text) => text.length)).toEqual([200, 200, 200, 200]);

    // A front matter that does not end in the part that is read, and a cut in the middle of an emoji.
    setCloudBrainStore(async () =>
      store({
        'skills/endless/SKILL.md': `---\nnote: ${long}\nuser-invocable: false\n---\n`,
        'skills/emoji/SKILL.md': `---\ntitle: ${'t'.repeat(198)}😀😀\n---\n`,
      }),
    );
    const skills = await readCloudSkills(vi.fn());
    expect(skills.some(({ name }) => name === 'endless')).toBe(false);
    expect(skills.find(({ name }) => name === 'emoji')?.title).toBe(`${'t'.repeat(198)}…`);
  });

  it("still lists Madison's skills when the brain cannot be read", async () => {
    setCloudBrainStore(async () => Promise.reject(new Error('R2 is down')));
    const failed = vi.fn();
    expect((await readCloudSkills(failed)).length).toBeGreaterThan(10);
    expect(failed).toHaveBeenCalledOnce();
  });
});

describe('readChatCatalog in the cloud', () => {
  afterEach(() => setCloudBrainStore(null));

  it('has the skills and the tools as commands, and never asks madison-agentd', async () => {
    setCloudBrainStore(async () => store({}));
    const { commands } = await readChatCatalog({ workspaceId: 'w1' });
    const names = commands.map((command) => command.name);
    expect(names).toContain('company-brain');
    expect(names).toContain('render_chart');
    expect(names).not.toContain('sync_codebase');
    expect(h.readAgentCatalog).not.toHaveBeenCalled();
  });

  it("offers the brain's products, assets and described files, Madison's own files, and the skills", async () => {
    setCloudBrainStore(async () =>
      store({
        'CLAUDE.md': 'x',
        'knowledge/products/shoes.md': '---\ntitle: Shoes\ndescription: What we sell.\n---\n',
        'knowledge/business/icp.md': '---\ntitle: Who buys\ndescription: Our buyers.\n---\n',
        'knowledge/business/notes.md': 'No description',
        'knowledge/tools.md': '---\ntitle: Our tools\ndescription: Ours.\n---\n',
        'assets/brand/logo.svg': '<svg/>',
        'assets/brand/two words.png': 'x',
        'skills/own-skill/SKILL.md': '---\ndescription: Only here\n---\n',
      }),
    );
    const { references } = await readChatCatalog({ workspaceId: 'w1' });
    const of = (ref: string) => references.filter((one) => one.ref === ref);
    expect(of('products/shoes')).toEqual([
      { ref: 'products/shoes', kind: 'product', title: 'Shoes', description: 'What we sell.', group: 'Products', mediaType: null },
    ]);
    expect(of('assets/brand/logo.svg')).toMatchObject([{ kind: 'asset', mediaType: 'image/svg+xml' }]);
    expect(of('knowledge/business/icp.md')).toMatchObject([{ kind: 'knowledge', title: 'Who buys' }]);
    expect(of('knowledge/tools.md')).toMatchObject([{ title: 'Our tools' }]);
    expect(of('skills/own-skill')).toMatchObject([{ kind: 'skill', group: 'Skills' }]);
    expect(of('skills/company-brain')).toHaveLength(1);
    expect(of('knowledge/guidelines.md')).toHaveLength(1);
    expect(references.some(({ ref }) => ref.includes(' ') || ref === 'knowledge/business/notes.md' || ref === 'CLAUDE.md')).toBe(false);
  });

  it('offers the products, and the names of the assets, also when the brain has very many other notes', async () => {
    const notes = Object.fromEntries(
      Array.from({ length: 800 }, (_, i) => [`${i % 2 ? 'assets/notes' : 'knowledge/business'}/${i}.md`, '# Note']),
    );
    setCloudBrainStore(async () =>
      store({
        ...notes,
        'assets/logo.svg': '<svg/>',
        'assets/INDEX.md': '| `assets/logo.svg` | The logo | Blue. |',
        'knowledge/products/shoes.md': '---\ntitle: Shoes\ndescription: What we sell.\n---\n',
      }),
    );
    const { references } = await readChatCatalog({ workspaceId: 'w1' });
    expect(references.filter(({ ref }) => ref === 'products/shoes')).toHaveLength(1);
    expect(references.find(({ ref }) => ref === 'assets/logo.svg')?.title).toBe('The logo');
  });
});
