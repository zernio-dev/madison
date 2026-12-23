#!/usr/bin/env node
/**
 * Checks a company folder (a company brain) without Madison running: what the company-brain skill tells a person to run at its end.
 *
 *   node scripts/check-brain.mjs <folder>
 *
 * Run it from the Madison code, after `pnpm install`. It checks:
 * - madison.yaml against the same schema as Madison's start (packages/core/madison/company-schema.ts);
 * - every file of the layout of examples/company/ is there (example-product.md and README.md may go), with every heading of its
 *   template in the same order, and CLAUDE.md with the imports of the example;
 * - each knowledge and asset file: its frontmatter, the paths it names, and each product file its sections (as a publish does);
 * - knowledge/products/INDEX.md lists every product, and assets/INDEX.md every asset and nothing that is missing;
 * - the links of the Brain map: the map of madison-agentd (apps/server/src/brain.ts), drawn on defaults/ with the folder on top;
 * - what every session loads stays under its cap.
 * It also counts the open questions and names the files that are still the template: these do not fail.
 *
 * Exit 0: the folder passes. Exit 1: a problem, each on its own line. Exit 2: the check did not run.
 */
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Node reads the TypeScript of the code itself and says so once per file; that note is not for the person.
process.removeAllListeners('warning');

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EXAMPLE = join(ROOT, 'examples/company');
const DEFAULTS = join(ROOT, 'defaults');
/** Files of the example that a filled-in folder may leave out: the template product, once a real one replaces it, and the README. */
const OPTIONAL = new Set(['README.md', 'knowledge/products/example-product.md']);
/** The line every template starts with ("> Template." or, in the product template, "> Template, not a real product"). */
const TEMPLATE_LINE = '> Template';
const PRODUCT_TEMPLATE = 'knowledge/products/example-product.md';
/** The headings below the title, in order: the skills find sections by these names. */
const headings = (text) =>
  text
    .split('\n')
    .filter((line) => /^#{2,6} /.test(line))
    .map((line) => line.trim());
const NAME = /^[a-z0-9][a-z0-9._-]*$/;
const UPPERCASE_OK = new Set(['INDEX.md', 'README.md', 'SKILL.md', 'FUTURE.md']);

/** Paths (with `/`) of every file under `dir` of `root`, hidden ones left out. */
function walk(root, dir = '') {
  const full = join(root, dir);
  if (!existsSync(full)) return [];
  const out = [];
  for (const entry of readdirSync(full, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(root, path));
    else if (entry.isFile()) out.push(path);
  }
  return out.sort();
}

/** Where a file of `defaults/` or of a company folder is in the folder that the agent reads (overlay.ts, brainToAgent). */
const agentPath = (path) => (path === 'skills' || path.startsWith('skills/') ? `.claude/${path}` : path);
const AGENT_PARTS = ['CLAUDE.md', 'knowledge', 'assets', 'skills'];

/** defaults/ with the company folder on top, as madison-agentd merges them: a company file replaces the default of its path. */
function mergeFolders(folder, into) {
  for (const source of [DEFAULTS, folder])
    for (const part of AGENT_PARTS) {
      if (existsSync(join(source, part))) cpSync(join(source, part), join(into, agentPath(part)), { recursive: true, force: true });
    }
}

/** The problems of `folder` (each one line), with notes that do not fail. */
export async function checkBrain(folder) {
  const [{ parseCompanyConfig }, { buildBrain }, { ALWAYS_LOADED_CAP }, catalog] = await Promise.all([
    import('../packages/core/madison/company-schema.ts'),
    import('../apps/server/src/brain.ts'),
    import('../apps/server/src/always-loaded.ts'),
    import('../apps/server/src/catalog.ts'),
  ]);
  // yaml is a dependency of packages/core, which pnpm installs there and not at the top.
  const { parse } = await import(createRequire(join(ROOT, 'packages/core/package.json')).resolve('yaml'));
  const problems = [];
  const notes = [];
  const files = walk(folder);
  const read = (path) => readFileSync(join(folder, path), 'utf8');

  // madison.yaml
  if (!existsSync(join(folder, 'madison.yaml'))) problems.push('madison.yaml is missing');
  else {
    try {
      const settings = parseCompanyConfig({ raw: parse(read('madison.yaml')), source: 'madison.yaml' });
      notes.push(`workspace: ${settings.workspace.id}${settings.workspace.name ? ` (${settings.workspace.name})` : ''}`);
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }

  // The layout of examples/company/.
  for (const path of walk(EXAMPLE)) if (!OPTIONAL.has(path) && !files.includes(path)) problems.push(`${path} is missing`);
  // Names, in the parts that the agent reads (the folder may hold other files of the company's own).
  for (const path of files.filter((p) => /^(knowledge|assets|skills)\//.test(p))) {
    const name = path.slice(path.lastIndexOf('/') + 1);
    if (!NAME.test(name.toLowerCase()) || (!UPPERCASE_OK.has(name) && name !== name.toLowerCase()))
      problems.push(`${path}: a file name is lowercase, with hyphens and no spaces`);
  }

  // The headings of each template, in order; a product file has those of the product template. CLAUDE.md keeps its imports.
  const example = (path) => readFileSync(join(EXAMPLE, path), 'utf8');
  for (const path of files.filter((p) => p.endsWith('.md'))) {
    const template = /^knowledge\/products\/[a-z0-9][a-z0-9-]*\.md$/.test(path) ? PRODUCT_TEMPLATE : path;
    if (!existsSync(join(EXAMPLE, template)) || path.endsWith('README.md')) continue;
    const own = headings(read(path));
    let at = 0;
    for (const heading of headings(example(template))) {
      const found = own.indexOf(heading, at);
      if (found === -1) {
        problems.push(`${path}: the heading "${heading}" is gone or out of its order`);
        break;
      }
      at = found + 1;
    }
  }
  if (files.includes('CLAUDE.md')) {
    const imports = (text) => [...text.matchAll(/^@(\S+?)\r?$/gm)].map((m) => m[1]);
    const own = imports(read('CLAUDE.md'));
    for (const path of imports(example('CLAUDE.md'))) if (!own.includes(path)) problems.push(`CLAUDE.md: the import @${path} is gone`);
    // The agent's database queries read the workspace from this line, and an import puts the id of that Madison in it.
    if (!/^Workspace id in Madison's database: `[^`\n]+`[ \t\r]*$/m.test(read('CLAUDE.md')))
      problems.push('CLAUDE.md: the line "Workspace id in Madison\'s database: `<id>`" is gone');
  }

  const merged = mkdtempSync(join(tmpdir(), 'check-brain-'));
  try {
    mergeFolders(folder, merged);

    // Each knowledge and asset file, as a publish checks it (catalog.ts, checkProductFile). A folder that a file names may be
    // empty, which git does not keep: only a named file must exist.
    for (const path of files.filter((p) => /^(knowledge|assets)\/.+\.md$/.test(p) && !p.endsWith('/README.md'))) {
      const text = read(path);
      const fm = catalog.parseFrontmatter(text);
      if (!fm.title) problems.push(`${path}: no frontmatter title`);
      if (!fm.description || fm.description.length > 200)
        problems.push(`${path}: the frontmatter description is missing or over 200 characters`);
      for (const named of catalog.namedPaths(text))
        if (/\.[a-z0-9]+$/i.test(named) && !existsSync(join(merged, named))) problems.push(`${path} names ${named}, which does not exist`);
      if (/^knowledge\/products\/[a-z0-9][a-z0-9-]*\.md$/.test(path)) {
        const gone = catalog.PRODUCT_SECTIONS.find((heading) => !text.includes(`\n${heading}\n`));
        if (gone) problems.push(`${path}: the section "${gone}" is gone`);
      }
      if (!text.includes(`\n${TEMPLATE_LINE}`)) continue;
      // A product file that kept the template's line tells Madison never to write an ad for it.
      if (path.startsWith('knowledge/products/') && path !== PRODUCT_TEMPLATE)
        problems.push(`${path} still has the template's line: delete the line that starts with "${TEMPLATE_LINE}"`);
      else notes.push(`${path} is still the template`);
    }

    // The two indexes.
    const productIndex = existsSync(join(folder, 'knowledge/products/INDEX.md')) ? read('knowledge/products/INDEX.md') : '';
    for (const path of files.filter((p) => /^knowledge\/products\/[a-z0-9][a-z0-9-]*\.md$/.test(p)))
      if (!productIndex.includes(`\`${path}\``)) problems.push(`knowledge/products/INDEX.md has no row for ${path}`);
    const assetRows = catalog.parseAssetIndex(existsSync(join(folder, 'assets/INDEX.md')) ? read('assets/INDEX.md') : '');
    for (const path of files.filter((p) => p.startsWith('assets/') && !/\/(INDEX|README)\.md$/.test(p))) {
      if (!assetRows[path]) problems.push(`assets/INDEX.md has no row for ${path}`);
      if (statSync(join(folder, path)).size > 300 * 1024)
        problems.push(`${path} is over 300 KB: keep it out of the folder and list its URL`);
    }
    for (const path of Object.keys(assetRows))
      if (!existsSync(join(merged, path))) problems.push(`assets/INDEX.md lists ${path}, which does not exist`);

    // The Brain map.
    const brain = buildBrain(merged);
    // Only the links of the folder's own files: a default that names a file it does not ship is not this folder's problem.
    const own = new Set(files.map(agentPath));
    for (const edge of brain.edges.filter((e) => e.broken && own.has(e.from)))
      problems.push(`broken link in the Brain map: ${edge.from} names ${edge.to}`);
    if (brain.alwaysLoaded.bytes > ALWAYS_LOADED_CAP)
      problems.push(`CLAUDE.md and its imports are ${brain.alwaysLoaded.bytes} bytes, over the cap of ${ALWAYS_LOADED_CAP}`);
    const questions = brain.nodes
      .filter((n) => own.has(n.id))
      .flatMap((n) => n.openQuestions)
      .filter((q) => !/^none yet\.?$/i.test(q)).length;
    notes.push(`${brain.nodes.length} files and ${brain.edges.length} links in the Brain map, ${questions} open questions for staff`);
  } finally {
    rmSync(merged, { recursive: true, force: true });
  }
  return { problems, notes };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const folder = process.argv[2];
  if (!folder || process.argv.length > 3 || !existsSync(folder) || !statSync(folder).isDirectory()) {
    console.error('Use: node scripts/check-brain.mjs <folder of the company brain>');
    process.exit(2);
  }
  let result;
  try {
    result = await checkBrain(resolve(folder));
  } catch (error) {
    console.error(
      `The check did not run: ${error instanceof Error ? error.message : String(error)}. Run pnpm install in the Madison code first.`,
    );
    process.exit(2);
  }
  for (const note of result.notes) console.log(`  ${note}`);
  for (const problem of result.problems) console.log(`✖ ${problem}`);
  console.log(result.problems.length === 0 ? '✔ The brain passes.' : `${result.problems.length} problem(s).`);
  process.exit(result.problems.length === 0 ? 0 : 1);
}
