import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ApiError } from '@madison/core/api/errors';
import {
  brainBase,
  chatStagedChange,
  compareStaged,
  dropChatStaged,
  MAX_WORKSPACE_STAGED_BYTES,
  readChatStaged,
  stageablePath,
  pruneChatStaged,
  readStagedEntries,
  stageChat,
  stagedCard,
  stagedPaths,
  writeChatStaged,
} from '../chat-staged';
import { R2BrainStore } from '../r2';
import { FakeR2 } from './fake-r2';

const WS = 'ws1';
const CHAT = 'chat-1';
const text = (s: string) => new TextEncoder().encode(s);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** A brain with these files, written through the store (so each has its SHA-256), and the store over it. */
async function brainWith(files: Record<string, string>) {
  const bucket = new FakeR2();
  const store = new R2BrainStore({ bucket, workspaceId: WS });
  const base = Object.fromEntries(Object.keys(files).map((path) => [path, null]));
  await store.publish({
    writes: Object.entries(files).map(([path, data]) => ({ path, data: text(data) })),
    deletes: [],
    base,
    author: 'setup',
    subject: 'start',
    source: 'import',
  });
  return { bucket, store };
}

const hashes = (files: Record<string, string>) => new Map(Object.entries(files).map(([path, data]) => [path, sha(data)]));

/** A run of a chat: its copy as made (`before`) and after the run (path to text), as the sandbox lists and reads them. */
const runOf = (before: Record<string, string>, after: Record<string, string>) => ({
  before: hashes(before),
  copy: hashes(after),
  read: async (path: string) => (path in after ? text(after[path]!) : null),
});

describe('stageablePath', () => {
  it('takes the four folders of a chat only, never settings, env files or paths that leave the brain', () => {
    for (const path of ['CLAUDE.md', 'knowledge/business/company.md', 'assets/brand/logo.svg', 'skills/x/SKILL.md'])
      expect(stageablePath(path)).toBe(true);
    for (const path of [
      'madison.yaml',
      'knowledge/.env',
      'knowledge/prod.env.local',
      'notes.md',
      '../knowledge/a.md',
      'knowledge/../CLAUDE.md',
      'knowledge/.hidden.md',
      '/knowledge/a.md',
      'knowledge\\a.md',
      'CLAUDE.md/x',
    ])
      expect(stageablePath(path)).toBe(false);
  });
});

describe('a chat staged in R2', () => {
  it('writes, reads back and drops, outside the brain', async () => {
    const bucket = new FakeR2();
    await writeChatStaged(bucket, WS, CHAT, {
      entries: [
        { path: 'knowledge/a.md', status: 'added', base: null },
        { path: 'CLAUDE.md', status: 'deleted', base: 'e1' },
      ],
      files: new Map([['knowledge/a.md', text('A')]]),
    });
    expect([...bucket.objects.keys()].sort()).toEqual([
      'ws/ws1/chat-staged/chat-1/files/knowledge/a.md',
      'ws/ws1/chat-staged/chat-1/manifest.json',
    ]);
    const back = await readChatStaged(bucket, WS, CHAT);
    expect(back?.entries).toEqual([
      { path: 'knowledge/a.md', status: 'added', base: null },
      { path: 'CLAUDE.md', status: 'deleted', base: 'e1' },
    ]);
    expect(new TextDecoder().decode(back?.files.get('knowledge/a.md'))).toBe('A');
    // A smaller set replaces it, and its old files go.
    await writeChatStaged(bucket, WS, CHAT, { entries: [{ path: 'CLAUDE.md', status: 'deleted', base: 'e1' }], files: new Map() });
    expect([...bucket.objects.keys()]).toEqual(['ws/ws1/chat-staged/chat-1/manifest.json']);
    // A drop of an older version of the set leaves the set that replaced it.
    const version = (await readStagedEntries(bucket, WS, CHAT))!.version;
    await writeChatStaged(bucket, WS, CHAT, { entries: [{ path: 'CLAUDE.md', status: 'deleted', base: 'e2' }], files: new Map() });
    expect(await dropChatStaged(bucket, WS, CHAT, version)).toBe(false);
    expect((await readStagedEntries(bucket, WS, CHAT))?.entries).toEqual([{ path: 'CLAUDE.md', status: 'deleted', base: 'e2' }]);
    expect(await dropChatStaged(bucket, WS, CHAT, (await readStagedEntries(bucket, WS, CHAT))!.version)).toBe(true);
    expect(bucket.objects.size).toBe(0);
    expect(await readChatStaged(bucket, WS, CHAT)).toBeNull();
  });

  it('does not write a kept staged file again (given with no bytes), and writes one given with bytes', async () => {
    const bucket = new FakeR2();
    const entry = { path: 'knowledge/a.md', status: 'added' as const, base: null, sha256: sha('A') };
    await writeChatStaged(bucket, WS, CHAT, { entries: [entry], files: new Map([['knowledge/a.md', text('A')]]) });
    const puts: string[] = [];
    bucket.beforePut = (key) => puts.push(key);
    await writeChatStaged(bucket, WS, CHAT, { entries: [entry], files: new Map() });
    expect(puts).toEqual(['ws/ws1/chat-staged/chat-1/manifest.json']);
    puts.length = 0;
    await writeChatStaged(bucket, WS, CHAT, { entries: [entry], files: new Map([['knowledge/a.md', text('A')]]) });
    expect(puts).toEqual(['ws/ws1/chat-staged/chat-1/files/knowledge/a.md', 'ws/ws1/chat-staged/chat-1/manifest.json']);
  });

  it('refuses a path a chat may not stage, a chat id that leaves its prefix, and a manifest with a bad path', async () => {
    const bucket = new FakeR2();
    await expect(
      writeChatStaged(bucket, WS, CHAT, {
        entries: [{ path: 'madison.yaml', status: 'added', base: null }],
        files: new Map([['madison.yaml', text('x')]]),
      }),
    ).rejects.toThrow(/not a path a chat stages/);
    await expect(readChatStaged(bucket, WS, '../other')).rejects.toThrow(/chat id/);
    await expect(readChatStaged(bucket, WS, 'a/b')).rejects.toThrow(/chat id/);
    await bucket.put(
      'ws/ws1/chat-staged/chat-1/manifest.json',
      JSON.stringify({ version: 1, files: [{ path: '../x', status: 'added', base: null }] }),
    );
    await expect(readChatStaged(bucket, WS, CHAT)).rejects.toThrow(/not staged/);
  });
});

describe('stageChat', () => {
  it('stages what the run added, changed and removed in the four folders, with each base version; skips the rest', async () => {
    const { bucket } = await brainWith({ 'CLAUDE.md': '# Acme\n', 'knowledge/a.md': 'one\n', 'knowledge/gone.md': 'x\n' });
    const base = await brainBase(bucket, WS);
    const start = { 'CLAUDE.md': '# Acme\n', 'knowledge/a.md': 'one\n', 'knowledge/gone.md': 'x\n' };
    const result = await stageChat(bucket, WS, CHAT, {
      base,
      ...runOf(start, {
        'CLAUDE.md': '# Acme\n',
        'knowledge/a.md': 'one\ntwo\n',
        'knowledge/new.md': 'new\n',
        'madison.yaml': 'x: 1\n',
        'notes.txt': 'n\n',
      }),
    });
    expect(result.skipped.sort()).toEqual(['madison.yaml', 'notes.txt']);
    expect(result.files.map((f) => [f.path, f.status, f.additions, f.deletions])).toEqual([
      ['knowledge/a.md', 'modified', 1, 0],
      ['knowledge/gone.md', 'deleted', 0, 1],
      ['knowledge/new.md', 'added', 1, 0],
    ]);
    const staged = await readChatStaged(bucket, WS, CHAT);
    expect(staged?.entries.map(({ path, status, base: b }) => ({ path, status, base: b }))).toEqual([
      { path: 'knowledge/a.md', status: 'modified', base: base.get('knowledge/a.md')!.etag },
      { path: 'knowledge/gone.md', status: 'deleted', base: base.get('knowledge/gone.md')!.etag },
      { path: 'knowledge/new.md', status: 'added', base: null },
    ]);
    const version = staged!.version!;
    expect(result.version).toBe(version);
    expect(await stagedPaths(bucket, WS, CHAT)).toEqual({
      files: [
        { path: 'knowledge/a.md', status: 'modified' },
        { path: 'knowledge/gone.md', status: 'deleted' },
        { path: 'knowledge/new.md', status: 'added' },
      ],
      version,
    });
    expect(await stagedCard(bucket, WS, CHAT)).toEqual({ files: result.files, version });
    expect(await stagedCard(bucket, WS, 'other')).toEqual({ files: [], version: null });
  });

  it('never stages a removal of CLAUDE.md, and lets go of one that an older Madison staged', async () => {
    const start = { 'CLAUDE.md': '# Acme\n', 'knowledge/a.md': 'one\n' };
    const { bucket } = await brainWith(start);
    const base = await brainBase(bucket, WS);
    const removed = { base, ...runOf(start, { 'knowledge/a.md': 'one\n' }) };
    expect(await stageChat(bucket, WS, CHAT, removed)).toMatchObject({ files: [], masterKept: true, lost: false, version: null });
    await writeChatStaged(bucket, WS, CHAT, {
      entries: [{ path: 'CLAUDE.md', status: 'deleted', base: base.get('CLAUDE.md')!.etag }],
      files: new Map(),
    });
    // Madison's own CLAUDE.md is at its place in the copy then.
    const shown = { 'CLAUDE.md': '# Default\n', 'knowledge/a.md': 'one\n' };
    const next = await stageChat(bucket, WS, CHAT, { base, ...runOf(shown, shown) });
    expect(next).toMatchObject({ files: [], masterKept: false });
    expect(await readChatStaged(bucket, WS, CHAT)).toBeNull();
  });

  it('never takes a file the copy lacked from the start for a removal', async () => {
    const { bucket } = await brainWith({ 'knowledge/a.md': 'one\n', 'knowledge/b.md': 'b\n' });
    // The mount did not show b.md: the copy never had it, and the run did not touch it.
    const result = await stageChat(bucket, WS, CHAT, {
      base: await brainBase(bucket, WS),
      ...runOf({ 'knowledge/a.md': 'one\n' }, { 'knowledge/a.md': 'one\n' }),
    });
    expect(result).toEqual({ files: [], version: null, masterKept: false, skipped: [], changed: false, lost: false, notText: [] });
    expect(await readChatStaged(bucket, WS, CHAT)).toBeNull();
  });

  it('keeps the first base of a path across turns; a file published meanwhile or put back is no longer staged', async () => {
    const { bucket, store } = await brainWith({ 'knowledge/a.md': 'one\n', 'knowledge/b.md': 'b\n' });
    const first = await brainBase(bucket, WS);
    const brain = { 'knowledge/a.md': 'one\n', 'knowledge/b.md': 'b\n' };
    await stageChat(bucket, WS, CHAT, { base: first, ...runOf(brain, { 'knowledge/a.md': 'mine\n', 'knowledge/b.md': 'b2\n' }) });
    const before = (await readChatStaged(bucket, WS, CHAT))!;
    // Someone publishes a.md meanwhile; the next run's copy is the new brain with the chat's files on top, and it edits c.md.
    await store.publish({
      writes: [{ path: 'knowledge/a.md', data: text('theirs\n') }],
      deletes: [],
      base: { 'knowledge/a.md': first.get('knowledge/a.md')!.etag },
      author: 'x',
      subject: 'x',
      source: 'chat',
    });
    const mine = { 'knowledge/a.md': 'mine\n', 'knowledge/b.md': 'b2\n' };
    await stageChat(bucket, WS, CHAT, { base: await brainBase(bucket, WS), ...runOf(mine, { ...mine, 'knowledge/c.md': 'c\n' }) });
    const after = (await readChatStaged(bucket, WS, CHAT))!;
    expect(after.entries.map((e) => [e.path, e.base])).toEqual([
      ['knowledge/a.md', before.entries[0]!.base],
      ['knowledge/b.md', before.entries[1]!.base],
      ['knowledge/c.md', null],
    ]);
    // Its publish is refused: a.md changed since the chat started from it, and nothing is written.
    await expect(store.publish(chatStagedChange(after, { author: 'owner@example.com', subject: 's', sessionId: CHAT }))).rejects.toThrow(
      ApiError,
    );
    // b.md and c.md get published by another chat; a run that changes nothing then drops them from this one.
    await store.publish({
      writes: [
        { path: 'knowledge/b.md', data: text('b2\n') },
        { path: 'knowledge/c.md', data: text('c\n') },
      ],
      deletes: [],
      base: { 'knowledge/b.md': (await brainBase(bucket, WS)).get('knowledge/b.md')!.etag, 'knowledge/c.md': null },
      author: 'x',
      subject: 'x',
      source: 'chat',
    });
    const all = { ...mine, 'knowledge/c.md': 'c\n' };
    await stageChat(bucket, WS, CHAT, { base: await brainBase(bucket, WS), ...runOf(all, all) });
    expect((await readChatStaged(bucket, WS, CHAT))!.entries.map((e) => e.path)).toEqual(['knowledge/a.md']);
    // All put back as the brain has it: nothing is staged, and the card is told (changed: true, no files).
    const theirs = { 'knowledge/a.md': 'theirs\n', 'knowledge/b.md': 'b2\n', 'knowledge/c.md': 'c\n' };
    const last = await stageChat(bucket, WS, CHAT, { base: await brainBase(bucket, WS), ...runOf(all, theirs) });
    expect(last).toEqual({ files: [], version: null, masterKept: false, skipped: [], changed: true, lost: false, notText: [] });
    expect(await readChatStaged(bucket, WS, CHAT)).toBeNull();
  });

  it('compares a file with no SHA-256 by its bytes, and skips a changed file that cannot be read', async () => {
    const bucket = new FakeR2();
    await bucket.put('ws/ws1/brain/knowledge/old.md', text('old\n'));
    const base = await brainBase(bucket, WS);
    expect(base.get('knowledge/old.md')?.sha256).toBeNull();
    const same = await stageChat(bucket, WS, CHAT, { base, ...runOf({ 'knowledge/old.md': 'x\n' }, { 'knowledge/old.md': 'old\n' }) });
    expect(same.changed).toBe(false);
    const unreadable = await stageChat(bucket, WS, CHAT, {
      base,
      before: hashes({ 'knowledge/old.md': 'old\n' }),
      copy: hashes({ 'knowledge/old.md': 'other\n' }),
      read: async () => null,
    });
    expect(unreadable).toEqual({
      files: [],
      version: null,
      masterKept: false,
      skipped: ['knowledge/old.md'],
      changed: false,
      lost: true,
      notText: [],
    });
  });

  it('stages no page of the brain that is not plain text, and keeps a picture', async () => {
    const bucket = new FakeR2();
    const latin = new Uint8Array([0x63, 0x61, 0x66, 0xe9]);
    const copy = new Map(
      ['assets/a.png', 'knowledge/hidden.md', 'knowledge/latin.md', 'knowledge/plain.md'].map((path) => [path, sha(path)]),
    );
    const bytes: Record<string, Uint8Array> = {
      'knowledge/latin.md': latin,
      'knowledge/hidden.md': new Uint8Array([97, 0, 98]),
      'assets/a.png': latin,
    };
    const result = await stageChat(bucket, WS, CHAT, {
      base: new Map(),
      before: new Map(),
      copy,
      read: async (path) => bytes[path] ?? text('plain\n'),
    });
    expect(result.files.map(({ path }) => path)).toEqual(['assets/a.png', 'knowledge/plain.md']);
    const pages = ['knowledge/hidden.md', 'knowledge/latin.md'];
    expect(result).toMatchObject({ skipped: pages, notText: pages, lost: false });
  });

  it('gives a small file its diff before big ones take the room, in the order of the paths', async () => {
    const bucket = new FakeR2();
    const paths = [...Array.from({ length: 10 }, (_, i) => `knowledge/a${i}.md`), 'knowledge/z.md'];
    const read = async (path: string) => (path === 'knowledge/z.md' ? text('small\n') : new Uint8Array(1024 * 1024).fill(97));
    const copy = new Map(paths.map((path) => [path, sha(path)]));
    await stageChat(bucket, WS, CHAT, { base: new Map(), before: new Map(), copy, read });
    // The card of a later look: every file is read again from the bucket.
    const { files } = await stagedCard(bucket, WS, CHAT);
    expect(files.map(({ path }) => path)).toEqual(paths);
    expect(files.at(-1)!.diff).toContain('+small');
    expect(files.filter(({ diff }) => /too big to show a diff/.test(diff))).toHaveLength(3);
  });

  it('keeps at most 24 MB staged for one chat: the files past it are skipped', async () => {
    const bucket = new FakeR2();
    const big = new Uint8Array(10 * 1024 * 1024).fill(97);
    const copy = new Map(['knowledge/1.md', 'knowledge/2.md', 'knowledge/3.md'].map((path) => [path, sha(path)]));
    const result = await stageChat(bucket, WS, CHAT, { base: new Map(), before: new Map(), copy, read: async () => big });
    expect(result.files.map((f) => f.path)).toEqual(['knowledge/1.md', 'knowledge/2.md']);
    expect(result.files[0]!.diff).toMatch(/too big to show a diff/);
    expect(result.skipped).toEqual(['knowledge/3.md']);
    expect(result.lost).toBe(true);
  });

  it('keeps at most 200 MB staged for all chats of a workspace: a new change does not fit, what a chat staged before stays', async () => {
    const bucket = new FakeR2();
    const data = new Uint8Array(1024).fill(97);
    const change = (path: string) => ({ base: new Map(), before: new Map(), copy: new Map([[path, sha(path)]]), read: async () => data });
    expect(await stageChat(bucket, WS, CHAT, change('knowledge/1.md'))).toMatchObject({ skipped: [], lost: false });
    // Another chat of the workspace fills the room; one of another workspace does not count.
    const list = bucket.list.bind(bucket);
    let filled = `ws/other/chat-staged/chat-2/files/knowledge/x.md`;
    bucket.list = async (options) => {
      const page = await list(options);
      if (filled.startsWith(options.prefix))
        page.objects.push({ key: filled, size: MAX_WORKSPACE_STAGED_BYTES, etag: 'e', uploaded: new Date(0) });
      return page;
    };
    expect(await stageChat(bucket, WS, 'chat-3', change('knowledge/3.md'))).toMatchObject({ skipped: [], lost: false });
    filled = `ws/${WS}/chat-staged/chat-2/files/knowledge/x.md`;
    const kept = new Map([['knowledge/1.md', (await readStagedEntries(bucket, WS, CHAT))!.entries[0]!.sha256!]]);
    const again = await stageChat(bucket, WS, CHAT, {
      base: new Map(),
      before: kept,
      copy: new Map([...kept, ['knowledge/2.md', sha('2')]]),
      read: async () => data,
      overlaid: new Set(['knowledge/1.md']),
    });
    expect(again).toMatchObject({ files: [{ path: 'knowledge/1.md' }], skipped: ['knowledge/2.md'], lost: true });
    // It edits the file that it staged before, and the edit does not fit: the older one stays, with its bytes.
    const edited = await stageChat(bucket, WS, CHAT, {
      base: new Map(),
      before: kept,
      copy: new Map([['knowledge/1.md', sha('edited')]]),
      read: async () => new Uint8Array(2048).fill(97),
      overlaid: new Set(['knowledge/1.md']),
    });
    expect(edited).toMatchObject({ files: [{ path: 'knowledge/1.md' }], skipped: ['knowledge/1.md'], lost: true });
    expect((await readChatStaged(bucket, WS, CHAT))?.files.get('knowledge/1.md')).toEqual(data);
  });

  it('reads no brain file too big to diff for the card, and counts the reads against one budget', async () => {
    const bucket = new FakeR2();
    // With its SHA-256, as the store writes every file: no read is needed to compare it.
    const huge = new Uint8Array(2 * 1024 * 1024);
    await bucket.put('ws/ws1/brain/assets/huge.png', huge, { customMetadata: { sha256: createHash('sha256').update(huge).digest('hex') } });
    await bucket.put('ws/ws1/brain/knowledge/a.md', text('a\n'));
    const base = await brainBase(bucket, WS);
    const gets: string[] = [];
    const get = bucket.get.bind(bucket);
    bucket.get = async (key: string) => {
      gets.push(key);
      return get(key);
    };
    const result = await stageChat(bucket, WS, CHAT, {
      base,
      ...runOf({ 'assets/huge.png': 'h', 'knowledge/a.md': 'a\n' }, { 'knowledge/a.md': 'b\n' }),
    });
    expect(result.files.map((f) => [f.path, f.status])).toEqual([
      ['assets/huge.png', 'deleted'],
      ['knowledge/a.md', 'modified'],
    ]);
    expect(result.files[0]!.diff).toMatch(/too big to show a diff/);
    expect(gets.filter((key) => key.endsWith('assets/huge.png'))).toEqual([]);
  });

  it('prunes what the brain now has as staged, and keeps the rest of the set', async () => {
    const { bucket, store } = await brainWith({ 'knowledge/a.md': 'one\n', 'knowledge/b.md': 'b\n' });
    const base = await brainBase(bucket, WS);
    const brain = { 'knowledge/a.md': 'one\n', 'knowledge/b.md': 'b\n' };
    await stageChat(bucket, WS, CHAT, { base, ...runOf(brain, { 'knowledge/a.md': 'two\n' }) });
    const staged = (await readChatStaged(bucket, WS, CHAT))!;
    await store.publish(chatStagedChange(staged, { author: 'owner@example.com', subject: 's', sessionId: CHAT }));
    await pruneChatStaged(bucket, WS, CHAT);
    expect(await readChatStaged(bucket, WS, CHAT)).toBeNull();
    // A set with one published file and one that is not: only the published one goes.
    await stageChat(bucket, WS, CHAT, {
      base: await brainBase(bucket, WS),
      ...runOf({ 'knowledge/a.md': 'two\n' }, { 'knowledge/a.md': 'three\n', 'knowledge/c.md': 'c\n' }),
    });
    await store.publish({
      writes: [{ path: 'knowledge/c.md', data: text('c\n') }],
      deletes: [],
      base: { 'knowledge/c.md': null },
      author: 'x',
      subject: 'x',
      source: 'chat',
    });
    await pruneChatStaged(bucket, WS, CHAT);
    expect((await readChatStaged(bucket, WS, CHAT))!.entries.map((e) => e.path)).toEqual(['knowledge/a.md']);
    expect([...bucket.objects.keys()].filter((k) => k.includes('chat-staged/chat-1/files/'))).toEqual([
      'ws/ws1/chat-staged/chat-1/files/knowledge/a.md',
    ]);
  });

  it("bases a file on the brain's version now when the brain holds what the run started from (its own publish)", async () => {
    const { bucket, store } = await brainWith({ 'knowledge/a.md': 'one\n' });
    const first = await brainBase(bucket, WS);
    await stageChat(bucket, WS, CHAT, {
      base: first,
      ...runOf({ 'knowledge/a.md': 'one\n' }, { 'knowledge/a.md': 'two\n', 'knowledge/n.md': 'n\n' }),
    });
    // The next turn starts from the staged set; while it runs, that set is published.
    const start = { 'knowledge/a.md': 'two\n', 'knowledge/n.md': 'n\n' };
    const base = await brainBase(bucket, WS);
    await store.publish(
      chatStagedChange((await readChatStaged(bucket, WS, CHAT))!, { author: 'o@example.com', subject: 's', sessionId: CHAT }),
    );
    // The turn changes a.md again and removes n.md (which the publish added).
    await stageChat(bucket, WS, CHAT, { base, ...runOf(start, { 'knowledge/a.md': 'three\n' }) });
    const staged = (await readChatStaged(bucket, WS, CHAT))!;
    const now = await brainBase(bucket, WS);
    expect(staged.entries.map(({ path, status, base: b }) => ({ path, status, base: b }))).toEqual([
      { path: 'knowledge/a.md', status: 'modified', base: now.get('knowledge/a.md')!.etag },
      { path: 'knowledge/n.md', status: 'deleted', base: now.get('knowledge/n.md')!.etag },
    ]);
    // So its Approve is not refused for the chat's own published edit.
    await store.publish(chatStagedChange(staged, { author: 'o@example.com', subject: 's', sessionId: CHAT }));
    expect([...(await store.list()).keys()]).toEqual(['knowledge/a.md']);
  });

  it('keeps a file staged before and not changed since, without reading it back', async () => {
    const { bucket } = await brainWith({ 'knowledge/a.md': 'one\n' });
    await stageChat(bucket, WS, CHAT, {
      base: await brainBase(bucket, WS),
      ...runOf({ 'knowledge/a.md': 'one\n' }, { 'knowledge/a.md': 'two\n' }),
    });
    const start = { 'knowledge/a.md': 'two\n' };
    const reads: string[] = [];
    const result = await stageChat(bucket, WS, CHAT, {
      base: await brainBase(bucket, WS),
      before: hashes(start),
      copy: hashes({ ...start, 'knowledge/b.md': 'b\n' }),
      read: async (path) => {
        reads.push(path);
        return path === 'knowledge/b.md' ? text('b\n') : null;
      },
      overlaid: new Set(['knowledge/a.md']),
    });
    expect(reads).toEqual(['knowledge/b.md']);
    expect(result.files.map((f) => [f.path, f.status, f.additions])).toEqual([
      ['knowledge/a.md', 'modified', 1],
      ['knowledge/b.md', 'added', 1],
    ]);
    expect(new TextDecoder().decode((await readChatStaged(bucket, WS, CHAT))!.files.get('knowledge/a.md'))).toBe('two\n');

    // R2 lost the right bytes of a.md (a write that failed partway): the set says so, and the copy did not get it. A turn
    // that writes those bytes again reads them back and stages them anew.
    await bucket.put('ws/ws1/chat-staged/chat-1/files/knowledge/a.md', text('three\n'));
    const broken = (await readChatStaged(bucket, WS, CHAT))!;
    expect(broken.missing).toEqual(['knowledge/a.md']);
    const again: string[] = [];
    await stageChat(bucket, WS, CHAT, {
      base: await brainBase(bucket, WS),
      before: hashes({ 'knowledge/a.md': 'one\n', 'knowledge/b.md': 'b\n' }),
      copy: hashes({ 'knowledge/a.md': 'two\n', 'knowledge/b.md': 'b\n' }),
      read: async (path) => {
        again.push(path);
        return text('two\n');
      },
      overlaid: new Set(['knowledge/b.md']),
    });
    expect(again).toEqual(['knowledge/a.md']);
    const healed = (await readChatStaged(bucket, WS, CHAT))!;
    expect(healed.missing).toBeUndefined();
    expect(new TextDecoder().decode(healed.files.get('knowledge/a.md'))).toBe('two\n');
  });

  it('writes nothing once the deadline passed, and a versioned drop with no set drops nothing', async () => {
    const { bucket } = await brainWith({ 'knowledge/a.md': 'one\n' });
    const late = new AbortController();
    late.abort();
    await expect(
      stageChat(bucket, WS, CHAT, {
        base: await brainBase(bucket, WS),
        ...runOf({ 'knowledge/a.md': 'one\n' }, { 'knowledge/a.md': 'two\n' }),
        signal: late.signal,
      }),
    ).rejects.toThrow(/took too long/);
    expect(await readChatStaged(bucket, WS, CHAT)).toBeNull();
    await bucket.put('ws/ws1/chat-staged/chat-1/files/knowledge/x.md', text('x'));
    expect(await dropChatStaged(bucket, WS, CHAT, 'old')).toBe(false);
    expect(bucket.objects.has('ws/ws1/chat-staged/chat-1/files/knowledge/x.md')).toBe(true);
  });

  it('never writes a set over one that a decision changed meanwhile, and a staged file gone from R2 leaves the set', async () => {
    const { bucket } = await brainWith({ 'knowledge/a.md': 'one\n' });
    await stageChat(bucket, WS, CHAT, {
      base: await brainBase(bucket, WS),
      ...runOf({ 'knowledge/a.md': 'one\n' }, { 'knowledge/a.md': 'two\n' }),
    });
    const start = { 'knowledge/a.md': 'two\n' };
    // A Reject drops the set while the next turn's staging writes its files.
    bucket.beforePut = (key) => {
      if (!key.endsWith('files/knowledge/b.md')) return;
      for (const name of [...bucket.objects.keys()]) if (name.startsWith('ws/ws1/chat-staged/chat-1/')) bucket.objects.delete(name);
    };
    await expect(
      stageChat(bucket, WS, CHAT, { base: await brainBase(bucket, WS), ...runOf(start, { ...start, 'knowledge/b.md': 'b\n' }) }),
    ).rejects.toThrow(/changed meanwhile/);
    bucket.beforePut = null;
    expect(bucket.objects.has('ws/ws1/chat-staged/chat-1/manifest.json')).toBe(false);

    // A manifest that names a file R2 lost: the rest of the set still reads.
    await stageChat(bucket, WS, CHAT, {
      base: await brainBase(bucket, WS),
      ...runOf({ 'knowledge/a.md': 'one\n' }, { 'knowledge/a.md': 'two\n', 'knowledge/c.md': 'c\n' }),
    });
    await bucket.delete(['ws/ws1/chat-staged/chat-1/files/knowledge/c.md']);
    expect((await readChatStaged(bucket, WS, CHAT))!.entries.map((e) => e.path)).toEqual(['knowledge/a.md']);
  });

  it('a write stopped at its deadline leaves the old manifest, and a file whose bytes it changed leaves the set', async () => {
    const { bucket } = await brainWith({ 'knowledge/a.md': 'one\n' });
    await stageChat(bucket, WS, CHAT, {
      base: await brainBase(bucket, WS),
      ...runOf({ 'knowledge/a.md': 'one\n' }, { 'knowledge/a.md': 'two\n' }),
    });
    const version = (await readChatStaged(bucket, WS, CHAT))!.version;
    const start = { 'knowledge/a.md': 'two\n' };
    const deadline = new AbortController();
    bucket.beforePut = (key) => {
      if (key.endsWith('files/knowledge/b.md')) deadline.abort();
    };
    await expect(
      stageChat(bucket, WS, CHAT, {
        base: await brainBase(bucket, WS),
        ...runOf(start, { 'knowledge/a.md': 'three\n', 'knowledge/b.md': 'b\n' }),
        signal: deadline.signal,
      }),
    ).rejects.toThrow(/took too long/);
    bucket.beforePut = null;
    const after = (await readChatStaged(bucket, WS, CHAT))!;
    expect(after.version).toBe(version);
    // a.md was written over with the failed turn's bytes: the card showed "two", so it is not offered for a publish.
    expect(after.entries).toEqual([]);
  });

  it('bases a path whose staged removal was published on nothing, so the chat can add it again', async () => {
    const { bucket, store } = await brainWith({ 'knowledge/a.md': 'one\n', 'knowledge/b.md': 'b\n' });
    const all = { 'knowledge/a.md': 'one\n', 'knowledge/b.md': 'b\n' };
    await stageChat(bucket, WS, CHAT, { base: await brainBase(bucket, WS), ...runOf(all, { 'knowledge/a.md': 'one\n' }) });
    const base = await brainBase(bucket, WS);
    await store.publish(
      chatStagedChange((await readChatStaged(bucket, WS, CHAT))!, { author: 'o@example.com', subject: 's', sessionId: CHAT }),
    );
    await stageChat(bucket, WS, CHAT, {
      base,
      ...runOf({ 'knowledge/a.md': 'one\n' }, { 'knowledge/a.md': 'one\n', 'knowledge/b.md': 'b2\n' }),
    });
    const staged = (await readChatStaged(bucket, WS, CHAT))!;
    expect(staged.entries.map(({ path, status, base: b }) => ({ path, status, base: b }))).toEqual([
      { path: 'knowledge/b.md', status: 'added', base: null },
    ]);
    await store.publish(chatStagedChange(staged, { author: 'o@example.com', subject: 's', sessionId: CHAT }));
  });

  it("keeps the removal of a company file in whose place Madison's default shows in the next turn", async () => {
    const path = 'skills/weekly-review/SKILL.md';
    const { bucket, store } = await brainWith({ [path]: 'ours\n', 'knowledge/a.md': 'one\n' });
    const base = await brainBase(bucket, WS);
    const etag = base.get(path)!.etag;
    await stageChat(bucket, WS, CHAT, { base, ...runOf({ [path]: 'ours\n' }, {}) });
    // The next run's folder has the default at that path, before and after it.
    await stageChat(bucket, WS, CHAT, { base, ...runOf({ [path]: 'default\n' }, { [path]: 'default\n', 'knowledge/b.md': 'b\n' }) });
    const staged = (await readChatStaged(bucket, WS, CHAT))!;
    expect(staged.entries.map((e) => `${e.path} ${e.status} ${e.base}`)).toEqual(['knowledge/b.md added null', `${path} deleted ${etag}`]);
    await store.publish(chatStagedChange(staged, { author: 'o@example.com', subject: 's', sessionId: CHAT }));
    expect((await store.list()).has(path)).toBe(false);
    // Published: nothing of it is left to stage. A run that writes the file again makes it the company's own.
    await stageChat(bucket, WS, CHAT, { base: await brainBase(bucket, WS), ...runOf({ [path]: 'default\n' }, { [path]: 'default\n' }) });
    expect(await readChatStaged(bucket, WS, CHAT)).toBeNull();
    await stageChat(bucket, WS, CHAT, { base: await brainBase(bucket, WS), ...runOf({ [path]: 'default\n' }, { [path]: 'new\n' }) });
    expect((await readChatStaged(bucket, WS, CHAT))!.entries.map((e) => `${e.path} ${e.status} ${e.base}`)).toEqual([`${path} added null`]);
  });

  it("starts a file from nothing when its removal was published during the turn that writes it over Madison's default", async () => {
    const path = 'skills/weekly-review/SKILL.md';
    const { bucket, store } = await brainWith({ [path]: 'ours\n' });
    const base = await brainBase(bucket, WS);
    await stageChat(bucket, WS, CHAT, { base, ...runOf({ [path]: 'ours\n' }, {}) });
    // The next turn began with the default at that path; meanwhile a person publishes the removal.
    const meta = { author: 'o@example.com', subject: 's', sessionId: CHAT };
    await store.publish(chatStagedChange((await readChatStaged(bucket, WS, CHAT))!, meta));
    await stageChat(bucket, WS, CHAT, { base, ...runOf({ [path]: 'default\n' }, { [path]: 'new\n' }) });
    const staged = (await readChatStaged(bucket, WS, CHAT))!;
    expect(staged.entries.map((e) => `${e.path} ${e.status} ${e.base}`)).toEqual([`${path} added null`]);
    await store.publish(chatStagedChange(staged, meta));
    expect((await store.list()).has(path)).toBe(true);
  });

  it('publishes through the store as the person who approved, with the history entry for Undo', async () => {
    const { bucket, store } = await brainWith({ 'knowledge/a.md': 'one\n', 'knowledge/gone.md': 'x\n' });
    await stageChat(bucket, WS, CHAT, {
      base: await brainBase(bucket, WS),
      ...runOf({ 'knowledge/a.md': 'one\n', 'knowledge/gone.md': 'x\n' }, { 'knowledge/a.md': 'two\n', 'knowledge/new.md': 'n\n' }),
    });
    const change = chatStagedChange((await readChatStaged(bucket, WS, CHAT))!, {
      author: 'member@example.com',
      subject: 'Brain edits from a chat (3 files)',
      sessionId: CHAT,
    });
    expect(change.source).toBe('chat');
    const result = await store.publish(change);
    expect(result).toMatchObject({ added: 1, changed: 1, removed: 1 });
    expect([...(await store.list()).keys()].sort()).toEqual(['knowledge/a.md', 'knowledge/new.md']);
  });
});

describe('two chats that edit one brain file', () => {
  const CHAT_B = 'chat-2';
  const by = (author: string) => ({ author, subject: 'x', sessionId: CHAT });

  /** Chats A and B both start from "one", and A's edit is published. */
  async function twoChats() {
    const { bucket, store } = await brainWith({ 'knowledge/a.md': 'one\n', 'knowledge/b.md': 'b\n' });
    const base = await brainBase(bucket, WS);
    const start = { 'knowledge/a.md': 'one\n', 'knowledge/b.md': 'b\n' };
    await stageChat(bucket, WS, CHAT, { base, ...runOf(start, { ...start, 'knowledge/a.md': 'from A\n' }) });
    await stageChat(bucket, WS, CHAT_B, { base, ...runOf(start, { 'knowledge/a.md': 'from B\n', 'knowledge/b.md': 'b2\n' }) });
    await store.publish(chatStagedChange((await readChatStaged(bucket, WS, CHAT))!, by('a@x.test')));
    return { bucket, store, start };
  }

  it("shows B the file as it is now against B's edit, and publishes over exactly the version B saw", async () => {
    const { bucket, store } = await twoChats();
    const staged = (await readChatStaged(bucket, WS, CHAT_B))!;
    // As before: over the first version, the store refuses it.
    await expect(store.publish(chatStagedChange(staged, by('b@x.test')))).rejects.toMatchObject({ status: 409 });

    const { conflict } = await compareStaged(store, staged);
    const now = (await store.list()).get('knowledge/a.md')!.etag;
    expect(conflict).toMatchObject({ version: staged.version, files: [{ path: 'knowledge/a.md', status: 'modified', now, whole: true }] });
    expect(conflict!.files).toHaveLength(1);
    expect(conflict!.files[0]!.diff).toContain('-from A\n+from B');

    const seen = { version: conflict!.version, files: { 'knowledge/a.md': now } };
    const again = await compareStaged(store, staged, seen);
    expect(again.conflict).toBeNull();
    await store.publish(chatStagedChange(staged, by('b@x.test'), again.over));
    expect(bucket.text(`ws/${WS}/brain/knowledge/a.md`)).toBe('from B\n');
    expect(bucket.text(`ws/${WS}/brain/knowledge/b.md`)).toBe('b2\n');
  });

  it('refuses again when the file, or the staged set, changed after B looked: nothing unseen is replaced', async () => {
    const { bucket, store } = await twoChats();
    const staged = (await readChatStaged(bucket, WS, CHAT_B))!;
    const first = (await compareStaged(store, staged)).conflict!;
    const seen = { version: first.version, files: { 'knowledge/a.md': first.files[0]!.now } };
    const third = {
      writes: [{ path: 'knowledge/a.md', data: text('from C\n') }],
      deletes: [],
      base: { 'knowledge/a.md': first.files[0]!.now },
      author: 'c@x.test',
      subject: 'c',
      source: 'chat' as const,
    };
    // A set of another version: what the person saw is not what would be published.
    expect((await compareStaged(store, staged, { ...seen, version: 'other' })).conflict).not.toBeNull();
    // The same when no file of the new set changed in the brain: the person looked at another set.
    const fresh = {
      ...staged,
      version: 'newer',
      entries: staged.entries.map((entry) => ({ ...entry, base: entry.path === 'knowledge/a.md' ? first.files[0]!.now : entry.base })),
    };
    expect((await compareStaged(store, fresh, seen)).conflict).toEqual({ version: 'newer', files: [] });
    expect((await compareStaged(store, fresh)).conflict).toBeNull();
    // The approve passed the comparison, and C publishes before the write: the store's own check refuses it.
    const { over } = await compareStaged(store, staged, seen);
    await store.publish(third);
    await expect(store.publish(chatStagedChange(staged, by('b@x.test'), over))).rejects.toMatchObject({ status: 409 });
    const second = (await compareStaged(store, staged, seen)).conflict!;
    expect(second.files[0]!.diff).toContain('-from C\n+from B');
    expect(bucket.text(`ws/${WS}/brain/knowledge/a.md`)).toBe('from C\n');
    // A path that the person was not shown is a conflict too.
    expect((await compareStaged(store, staged, { version: first.version, files: {} })).conflict).not.toBeNull();
  });

  it("still lets B publish after more turns, and B's edit stays staged all along", async () => {
    const { bucket, store } = await twoChats();
    const brain = { 'knowledge/a.md': 'from B\n', 'knowledge/b.md': 'b2\n' };
    await stageChat(bucket, WS, CHAT_B, {
      base: await brainBase(bucket, WS),
      ...runOf(brain, { ...brain, 'knowledge/a.md': 'from B, more\n' }),
    });
    const staged = (await readChatStaged(bucket, WS, CHAT_B))!;
    const conflict = (await compareStaged(store, staged)).conflict!;
    expect(conflict.files[0]!.diff).toContain('-from A\n+from B, more');
    const { over } = await compareStaged(store, staged, { version: conflict.version, files: { 'knowledge/a.md': conflict.files[0]!.now } });
    await store.publish(chatStagedChange(staged, by('b@x.test'), over));
    expect(bucket.text(`ws/${WS}/brain/knowledge/a.md`)).toBe('from B, more\n');
  });

  it('asks nothing for an edit that the brain already has, and shows a removed, a removing and a big file as they are', async () => {
    const big = 'x'.repeat(1024 * 1024 + 1);
    const files = {
      'knowledge/same.md': '1',
      'knowledge/gone.md': '1',
      'knowledge/drop.md': '1',
      'knowledge/big.md': '1',
      'knowledge/both.md': '1',
    };
    const { bucket, store } = await brainWith(files);
    const base = await brainBase(bucket, WS);
    await stageChat(bucket, WS, CHAT_B, {
      base,
      ...runOf(files, { 'knowledge/same.md': 'new', 'knowledge/gone.md': 'mine', 'knowledge/big.md': 'mine' }),
    });
    const v = (path: string) => base.get(path)!.etag;
    await store.publish({
      writes: [
        { path: 'knowledge/same.md', data: text('new') },
        { path: 'knowledge/drop.md', data: text('newer') },
        { path: 'knowledge/big.md', data: text(big) },
      ],
      deletes: ['knowledge/gone.md', 'knowledge/both.md'],
      base: Object.fromEntries(Object.keys(files).map((path) => [path, v(path)])),
      author: 'a@x.test',
      subject: 'a',
      source: 'chat',
    });
    const staged = (await readChatStaged(bucket, WS, CHAT_B))!;
    const conflict = (await compareStaged(store, staged)).conflict!;
    const shown = Object.fromEntries(conflict.files.map((file) => [file.path, file]));
    expect(Object.keys(shown).sort()).toEqual(['knowledge/big.md', 'knowledge/drop.md', 'knowledge/gone.md']);
    expect(shown['knowledge/gone.md']).toMatchObject({ now: null, status: 'added', whole: true });
    expect(shown['knowledge/drop.md']).toMatchObject({ status: 'deleted', whole: true });
    expect(shown['knowledge/drop.md']!.diff).toContain('-newer');
    expect(shown['knowledge/big.md']).toMatchObject({ whole: false });

    const { over } = await compareStaged(store, staged, {
      version: conflict.version,
      files: Object.fromEntries(conflict.files.map(({ path, now }) => [path, now])),
    });
    expect([...over.done].sort()).toEqual(['knowledge/both.md', 'knowledge/same.md']);
    await store.publish(chatStagedChange(staged, by('b@x.test'), over));
    expect([...(await store.list()).keys()].sort()).toEqual(['knowledge/big.md', 'knowledge/gone.md', 'knowledge/same.md']);
  });
});
