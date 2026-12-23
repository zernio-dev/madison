import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@madison/core/api/errors';
import { listCompanyTree, MAX_FILE_BYTES, MAX_TREE_ENTRIES, readCompanyFile } from '../brain/company-files';
import type { TreeNode } from '../brain/company-files-types';

let scratch: string;
let company: string;
let outside: string;

const refusal = (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error('expected a refusal');
    },
    (error: unknown) => error as ApiError,
  );
const namesOf = (nodes: TreeNode[]) => nodes.map((node) => node.name);
const find = (nodes: TreeNode[], path: string): TreeNode | undefined =>
  nodes
    .flatMap((node) => [node, ...(node.type === 'folder' ? [find(node.children, path)].filter((found): found is TreeNode => !!found) : [])])
    .find((node) => node.path === path);

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), 'company-files-')));
  company = join(scratch, 'company');
  outside = join(scratch, 'outside');
  mkdirSync(company);
  mkdirSync(outside);
  writeFileSync(join(outside, 'secret.txt'), 'secret');
  vi.stubEnv('MADISON_COMPANY_DIR', company);
  vi.stubEnv('MADISON_COMPANY_HOST_DIR', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  // Only the folder this test made, named by the scratch variable that beforeEach set from mkdtemp.
  rmSync(scratch, { recursive: true, force: true });
});

describe('listCompanyTree', () => {
  it('puts folders first, then files, each by name, and leaves hidden names out', async () => {
    mkdirSync(join(company, 'knowledge'));
    mkdirSync(join(company, 'Assets'));
    mkdirSync(join(company, '.git'));
    writeFileSync(join(company, '.git', 'config'), 'x');
    writeFileSync(join(company, '.DS_Store'), 'x');
    writeFileSync(join(company, 'madison.yaml'), 'a: 1');
    writeFileSync(join(company, 'CLAUDE.md'), '# Hi');
    writeFileSync(join(company, 'README.md'), '# Readme');
    writeFileSync(join(company, 'knowledge', 'icp.md'), 'icp');
    const tree = await listCompanyTree();
    expect(namesOf(tree.children)).toEqual(['Assets', 'knowledge', 'CLAUDE.md', 'madison.yaml', 'README.md']);
    expect(find(tree.children, 'knowledge/icp.md')).toMatchObject({ type: 'file', size: 3 });
    expect(tree.truncated).toBe(false);
  });

  it('cuts the deepest and last entries, never the top folders', async () => {
    // A first folder that alone is bigger than the limit must not push out the folders after it.
    mkdirSync(join(company, 'a-big'));
    for (let index = 0; index < MAX_TREE_ENTRIES + 10; index += 1) writeFileSync(join(company, 'a-big', `f${index}.txt`), '');
    mkdirSync(join(company, 'z-knowledge'));
    writeFileSync(join(company, 'z-knowledge', 'icp.md'), 'icp');
    const tree = await listCompanyTree();
    expect(namesOf(tree.children)).toEqual(['a-big', 'z-knowledge']);
    expect(tree.truncated).toBe(true);
  });

  it('says so when a folder is deeper than the walk goes', async () => {
    let folder = company;
    for (let depth = 0; depth < 25; depth += 1) {
      folder = join(folder, 'd');
      mkdirSync(folder);
    }
    expect((await listCompanyTree()).truncated).toBe(true);
  });

  it('goes on with the other folders when one is deeper than the walk goes', async () => {
    // Two chains of folders, each with a file at every level: the walk must read the second one as far as the first.
    for (const chain of ['a-deep', 'z-deep']) {
      let folder = join(company, chain);
      mkdirSync(folder);
      for (let depth = 0; depth < 25; depth += 1) {
        writeFileSync(join(folder, 'x.md'), 'x');
        folder = join(folder, 'd');
        mkdirSync(folder);
      }
    }
    const tree = await listCompanyTree();
    const deepest = (chain: string) => {
      let node = tree.children.find((child) => child.name === chain);
      let levels = 0;
      while (node?.type === 'folder' && node.children.some((child) => child.type === 'file')) {
        levels += 1;
        node = node.children.find((child) => child.type === 'folder');
      }
      return levels;
    };
    expect(tree.truncated).toBe(true);
    expect(deepest('a-deep')).toBeGreaterThanOrEqual(20);
    expect(deepest('z-deep')).toBe(deepest('a-deep'));
  });

  it('lists an empty folder', async () => {
    mkdirSync(join(company, 'empty'));
    expect((await listCompanyTree()).children).toEqual([{ name: 'empty', path: 'empty', type: 'folder', children: [] }]);
  });

  it('leaves out a link to a folder, a link that leads out, a link to a hidden file and a broken link', async () => {
    mkdirSync(join(company, 'real'));
    writeFileSync(join(company, 'real', 'a.md'), 'a');
    writeFileSync(join(company, '.hidden'), 'h');
    symlinkSync(outside, join(company, 'folder-out'));
    symlinkSync(join(company, 'real'), join(company, 'folder-in'));
    symlinkSync('/etc/passwd', join(company, 'passwd'));
    symlinkSync(join(outside, 'secret.txt'), join(company, 'secret'));
    symlinkSync(join(company, '.hidden'), join(company, 'to-hidden'));
    symlinkSync(join(company, 'nothing'), join(company, 'broken'));
    symlinkSync(join(company, 'real', 'a.md'), join(company, 'inside.md'));
    expect(namesOf((await listCompanyTree()).children)).toEqual(['real', 'inside.md']);
  });

  it('does not loop on a link to its own folder', async () => {
    symlinkSync(company, join(company, 'loop'));
    expect((await listCompanyTree()).children).toEqual([]);
  });

  it('stops at the entry limit and says so', async () => {
    for (let index = 0; index < MAX_TREE_ENTRIES + 10; index += 1)
      writeFileSync(join(company, `f${String(index).padStart(5, '0')}.txt`), '');
    const tree = await listCompanyTree();
    expect(tree.children).toHaveLength(MAX_TREE_ENTRIES);
    expect(tree.truncated).toBe(true);
  });

  it('gives the folder path as the host knows it: as set, absolute or relative, else the real path', async () => {
    expect(await listCompanyTree()).toMatchObject({ hostPath: company, hostPathRelative: false });
    vi.stubEnv('MADISON_COMPANY_HOST_DIR', '/Users/me/madison/company');
    expect(await listCompanyTree()).toMatchObject({ hostPath: '/Users/me/madison/company', hostPathRelative: false });
    vi.stubEnv('MADISON_COMPANY_HOST_DIR', './company');
    expect(await listCompanyTree()).toMatchObject({ hostPath: './company', hostPathRelative: true });
  });

  it('answers 404 when there is no company folder, and when the setting names a file', async () => {
    vi.stubEnv('MADISON_COMPANY_DIR', join(scratch, 'missing'));
    expect((await refusal(listCompanyTree())).status).toBe(404);
    writeFileSync(join(scratch, 'file'), 'x');
    vi.stubEnv('MADISON_COMPANY_DIR', join(scratch, 'file'));
    expect((await refusal(listCompanyTree())).status).toBe(404);
  });
});

describe('readCompanyFile', () => {
  beforeEach(() => {
    mkdirSync(join(company, 'knowledge'));
    writeFileSync(join(company, 'README.md'), '# Hello\n\nA *file*.');
    writeFileSync(join(company, 'madison.yaml'), 'a: 1\n');
    writeFileSync(join(company, 'knowledge', 'icp.md'), 'icp');
    writeFileSync(join(company, '.hidden'), 'hidden');
    mkdirSync(join(company, '.git'));
    writeFileSync(join(company, '.git', 'config'), 'x');
  });

  it('reads markdown as markdown and other text as plain text', async () => {
    expect(await readCompanyFile('README.md')).toEqual({
      kind: 'text',
      path: 'README.md',
      size: 18,
      markdown: true,
      content: '# Hello\n\nA *file*.',
    });
    expect(await readCompanyFile('madison.yaml')).toMatchObject({ kind: 'text', markdown: false, content: 'a: 1\n' });
    expect(await readCompanyFile('knowledge/icp.md')).toMatchObject({ kind: 'text', markdown: true, content: 'icp' });
  });

  it('reads text in any alphabet and an empty file', async () => {
    writeFileSync(join(company, 'guía.txt'), 'señal 日本語');
    writeFileSync(join(company, 'empty.txt'), '');
    expect(await readCompanyFile('guía.txt')).toMatchObject({ kind: 'text', content: 'señal 日本語' });
    expect(await readCompanyFile('empty.txt')).toMatchObject({ kind: 'text', content: '', size: 0 });
  });

  it('says so for a file with a NUL byte or bytes that are not UTF-8', async () => {
    writeFileSync(join(company, 'a.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 1]));
    writeFileSync(join(company, 'latin1.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    expect(await readCompanyFile('a.png')).toEqual({ kind: 'binary', path: 'a.png', size: 7 });
    expect(await readCompanyFile('latin1.txt')).toMatchObject({ kind: 'binary' });
  });

  it('does not send a file over 1 MB, and shows one of exactly 1 MB', async () => {
    writeFileSync(join(company, 'big.txt'), 'a'.repeat(MAX_FILE_BYTES + 1));
    writeFileSync(join(company, 'edge.txt'), 'a'.repeat(MAX_FILE_BYTES));
    expect(await readCompanyFile('big.txt')).toEqual({ kind: 'too_big', path: 'big.txt', size: MAX_FILE_BYTES + 1 });
    expect(await readCompanyFile('edge.txt')).toMatchObject({ kind: 'text', size: MAX_FILE_BYTES });
  });

  it.each([
    ['empty', ''],
    ['..', '..'],
    ['up and down', 'knowledge/../README.md'],
    ['up out of the folder', '../outside/secret.txt'],
    ['deep up', 'knowledge/../../outside/secret.txt'],
    ['a dot part', './README.md'],
    ['an empty part', 'knowledge//icp.md'],
    ['a trailing slash', 'knowledge/'],
    ['absolute', '/etc/passwd'],
    ['absolute inside the folder', '/README.md'],
    ['a drive', 'C:/Windows/win.ini'],
    ['a NUL byte', 'README.md\0.txt'],
    ['a NUL byte before the end', 'READ\0ME.md'],
    ['a backslash', 'knowledge\\icp.md'],
    ['a backslash up', '..\\outside\\secret.txt'],
    ['a hidden file', '.hidden'],
    ['a file in a hidden folder', '.git/config'],
    ['a hidden part in the middle', 'knowledge/.git/config'],
    ['a long path', `${'a/'.repeat(600)}b`],
  ])('refuses %s with 400', async (_name, path) => {
    const error = await refusal(readCompanyFile(path));
    expect(error.status).toBe(400);
  });

  it.each([undefined, null, 5, {}, ['README.md']])('refuses a path that is not text: %j', async (path) => {
    expect((await refusal(readCompanyFile(path))).status).toBe(400);
  });

  it('reads a name that has a colon inside, and refuses a path with a drive and a slash', async () => {
    writeFileSync(join(company, 'a:b.md'), 'x');
    expect(await readCompanyFile('a:b.md')).toMatchObject({ kind: 'text', content: 'x' });
    expect(namesOf((await listCompanyTree()).children)).toContain('a:b.md');
  });

  it('refuses a folder', async () => {
    expect((await refusal(readCompanyFile('knowledge'))).status).toBe(400);
  });

  it('answers 404 for a file that is not there', async () => {
    expect((await refusal(readCompanyFile('nothing.md'))).status).toBe(404);
    expect((await refusal(readCompanyFile('knowledge/nothing.md'))).status).toBe(404);
  });

  it('refuses a link to /etc/passwd', async () => {
    symlinkSync('/etc/passwd', join(company, 'passwd'));
    expect((await refusal(readCompanyFile('passwd'))).status).toBe(400);
  });

  it('refuses a link to a file outside, a link to a folder outside, and a file below that folder', async () => {
    symlinkSync(join(outside, 'secret.txt'), join(company, 'secret.txt'));
    symlinkSync(outside, join(company, 'out'));
    symlinkSync('../../outside', join(company, 'knowledge', 'rel'));
    expect((await refusal(readCompanyFile('secret.txt'))).status).toBe(400);
    expect((await refusal(readCompanyFile('out'))).status).toBe(400);
    expect((await refusal(readCompanyFile('out/secret.txt'))).status).toBe(400);
    expect((await refusal(readCompanyFile('knowledge/rel/secret.txt'))).status).toBe(400);
  });

  it('refuses a link that goes out and back in by a name that looks like the folder', async () => {
    // company-evil is beside the company folder and starts with the same letters.
    mkdirSync(join(scratch, 'company-evil'));
    writeFileSync(join(scratch, 'company-evil', 'x.txt'), 'x');
    symlinkSync(join(scratch, 'company-evil', 'x.txt'), join(company, 'x.txt'));
    expect((await refusal(readCompanyFile('x.txt'))).status).toBe(400);
  });

  it('refuses a link into a hidden part of the folder', async () => {
    symlinkSync(join(company, '.git', 'config'), join(company, 'innocent.txt'));
    symlinkSync(join(company, '.hidden'), join(company, 'innocent2.txt'));
    expect((await refusal(readCompanyFile('innocent.txt'))).status).toBe(400);
    expect((await refusal(readCompanyFile('innocent2.txt'))).status).toBe(400);
  });

  it('reads a link to a file inside the folder', async () => {
    symlinkSync(join(company, 'README.md'), join(company, 'alias.md'));
    expect(await readCompanyFile('alias.md')).toMatchObject({ kind: 'text', content: '# Hello\n\nA *file*.' });
  });

  it('answers 404 for a broken link and for a link loop', async () => {
    symlinkSync(join(company, 'gone'), join(company, 'broken'));
    symlinkSync(join(company, 'b'), join(company, 'a'));
    symlinkSync(join(company, 'a'), join(company, 'b'));
    expect((await refusal(readCompanyFile('broken'))).status).toBe(404);
    expect((await refusal(readCompanyFile('a'))).status).toBe(404);
  });

  it('refuses a name that is not a regular file (a device)', async () => {
    symlinkSync('/dev/null', join(company, 'null'));
    expect((await refusal(readCompanyFile('null'))).status).toBe(400);
  });

  it('answers 404 for every path when there is no company folder', async () => {
    vi.stubEnv('MADISON_COMPANY_DIR', join(scratch, 'missing'));
    expect((await refusal(readCompanyFile('README.md'))).status).toBe(404);
  });

  it('follows a company folder that is itself a link, and still keeps inside its real path', async () => {
    const alias = join(scratch, 'alias');
    symlinkSync(company, alias);
    vi.stubEnv('MADISON_COMPANY_DIR', alias);
    expect(await readCompanyFile('README.md')).toMatchObject({ kind: 'text' });
    symlinkSync(join(outside, 'secret.txt'), join(company, 'secret.txt'));
    expect((await refusal(readCompanyFile('secret.txt'))).status).toBe(400);
  });
});
