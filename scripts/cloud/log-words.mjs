#!/usr/bin/env node
// The texts that the log sender may send: Madison's own, from her source. A log line can hold anything (the message of another
// service, a file name, a person's words), so the sender (infra/worker/src/log-sender/) keeps of a line only what stands in this list.
//
//   node scripts/cloud/log-words.mjs
//     (cloud-deploy.yml, before the log sender's deploy) writes infra/worker/src/log-sender/words.generated.json. Git ignores it.
//
// texts:  each text of the source, in the parts between its values: `run ${id} failed` is ["run ", " failed"].
// names:  the names of Madison's error classes.
// routes: the patterns of the web app's routes, as the framework names them: /api/chats/:id.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const OUT = 'infra/worker/src/log-sender/words.generated.json';
/** What the three Workers are built from. Not the components: they log in the browser. */
const SOURCES = [
  'apps/web/app',
  'apps/web/libs',
  'apps/web/worker',
  'apps/scheduler/src',
  'apps/scheduler/worker',
  'apps/server/src',
  'infra/worker/src',
  'packages',
];
const NOT_READ = new Set(['node_modules', 'dist', 'test', 'tests', '__tests__', 'scripts', 'log-sender']);
/** A longer text is a prompt or a page, not a line of the log. */
const MAX_CHARS = 400;
/** In the parts of a text with values: fewer say nothing, and would fit nearly every line. */
const MIN_LETTERS = 6;
/** In the start of a line: the `where` of an error, or what a log call gets: `chat: ${what}`. */
const MIN_PLACE_LETTERS = 4;
/** A person can write the same few words as a screen or an example of the source: such a short text counts only where Madison logs it. */
const MIN_WORDS = 4;

/** Its keys are the kinds of jobs. */
const JOB_KINDS = 'packages/jobs/src/results.ts';

const lettersOf = (text) => text.replace(/[^\p{L}]/gu, '').length;
const wordCount = (text) => text.match(/\p{L}[\p{L}'’-]*/gu)?.length ?? 0;
/** Also the made-up private values that the tests look for. */
const isTest = (name) => /\.(test|spec|e2e)\.[cm]?tsx?$|\.d\.ts$|(^|\/)(leaks|leak-patterns)\.ts$/.test(name);

function* filesIn(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (NOT_READ.has(entry.name)) continue;
    const path = join(folder, entry.name);
    if (entry.isDirectory()) yield* filesIn(path);
    else yield path;
  }
}

/** The parts of a text expression; null when it is none. A constant of the same file stands with its text. */
function partsOf(node, constants) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return [node.value];
  if (node?.type === 'Identifier' && constants.has(node.name)) return [constants.get(node.name)];
  if (node?.type === 'TemplateLiteral') {
    let parts = [node.quasis[0].value.cooked ?? ''];
    node.expressions.forEach((value, at) => {
      parts = joined(parts, partsOf(value, constants) ?? ['', '']);
      parts = joined(parts, [node.quasis[at + 1].value.cooked ?? '']);
    });
    return parts;
  }
  if (node?.type === 'BinaryExpression' && node.operator === '+') {
    const [left, right] = [partsOf(node.left, constants), partsOf(node.right, constants)];
    return left || right ? joined(left ?? ['', ''], right ?? ['', '']) : null;
  }
  return null;
}

const joined = (left, right) => [...left.slice(0, -1), left.at(-1) + right[0], ...right.slice(1)];

function* nodesOf(node) {
  if (!node || typeof node !== 'object') return;
  if (typeof node.type === 'string') yield node;
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) for (const one of value) yield* nodesOf(one);
    else if (value && typeof value === 'object') yield* nodesOf(value);
  }
}

const isLogCall = ({ type, callee }) =>
  type === 'CallExpression' && (['logger', 'console'].includes(callee.object?.name) || callee.name === 'reportError');
const nameOf = (node) => node?.name ?? node?.property?.name ?? node?.value;
const LOG_CALL = /^(log|logLine|alertLine|info|warn|error|critical)$/;
/** Where a text goes to the log: a call that writes a line, an error, or the reason that a line gives. */
const isLogged = (node) =>
  (node.type === 'CallExpression' &&
    (LOG_CALL.test(nameOf(node.callee)) || /^(reportError|refuse|fail|notNow|pass|unreadable)$/.test(nameOf(node.callee)))) ||
  (node.type === 'NewExpression' && /Error$/.test(nameOf(node.callee))) ||
  (node.type === 'Property' && /^(where|why|reason|error|what)$/.test(nameOf(node.key)));

/** Every node of a text that goes to the log, also by a name of the same file: a constant, or what a call gives for a parameter. */
function loggedOf(nodes) {
  const logged = new Set(nodes.filter(isLogged).flatMap((node) => [...nodesOf(node)]));
  const names = new Set([...logged].filter(({ type }) => type === 'Identifier').map(({ name }) => name));
  const add = (node) => {
    for (const one of nodesOf(node)) logged.add(one);
  };
  /** By the name of a function: which of its parameters it logs. */
  const given = new Map();
  for (const node of nodes) {
    const made = node.type === 'VariableDeclarator' ? node.init : node;
    if (node.type === 'VariableDeclarator' && names.has(node.id.name)) add(node.init);
    if (!Array.isArray(made?.params) || !node.id?.name) continue;
    given.set(
      node.id.name,
      made.params.flatMap((param, at) => (names.has((param.left ?? param).name) ? [at] : [])),
    );
  }
  for (const node of nodes) {
    if (node.type === 'CallExpression') for (const at of given.get(node.callee.name) ?? []) add(node.arguments[at]);
  }
  return logged;
}

/** The texts and the error names of one file. `parse` gives an ESTree program. */
export function wordsOf(parse, file, source) {
  const program = parse(file, source);
  const nodes = [...nodesOf(program)];
  // Of a page only what it logs: its other texts are for the screen.
  const read = file.endsWith('.tsx')
    ? nodes.filter(isLogCall).flatMap((call) => call.arguments.flatMap((one) => [...nodesOf(one)]))
    : nodes;
  const constants = new Map();
  for (const node of nodes) {
    if (node.type !== 'VariableDeclarator' || node.id.type !== 'Identifier') continue;
    const parts = partsOf(node.init, new Map());
    // The same name for two texts in one file: not known which one a line has.
    if (parts?.length === 1) constants.set(node.id.name, constants.has(node.id.name) ? null : parts[0]);
  }
  for (const [name, text] of constants) if (text === null) constants.delete(name);
  const logged = loggedOf(nodes);
  const places = new Set(
    nodes.flatMap((node) => {
      if (node.type === 'Property' && nameOf(node.key) === 'where') return [node.value];
      return node.type === 'CallExpression' && LOG_CALL.test(nameOf(node.callee)) ? node.arguments : [];
    }),
  );
  const jobKinds = new Set(file.endsWith(JOB_KINDS) ? nodes.filter(({ type }) => type === 'Property').map(({ key }) => key) : []);
  const counts = (node, parts, all) => {
    if (parts.length > 1) return lettersOf(all) >= (places.has(node) ? MIN_PLACE_LETTERS : MIN_LETTERS);
    // One word alone can be a word of a person too: only a kind of job, and `not-finished` and its like where Madison logs it.
    if (/^[a-z]+(-[a-z]+)+$/.test(all)) return jobKinds.has(node) || logged.has(node);
    return /[^\s] [^\s]/.test(all) && (wordCount(all) >= MIN_WORDS || logged.has(node));
  };
  const texts = [];
  const names = [];
  for (const node of nodes) {
    if (/^Class(Declaration|Expression)$/.test(node.type) && /Error$/.test(node.id?.name ?? '')) names.push(node.id.name);
  }
  for (const node of read) {
    if (node.type === 'Identifier') continue;
    const parts = partsOf(node, constants)?.map((part) => part.replace(/[\s\p{Cc}]+/gu, ' '));
    if (!parts) continue;
    const all = parts.join('');
    if (all.length > MAX_CHARS) continue;
    if (counts(node, parts, all)) texts.push(parts);
  }
  return { texts, names };
}

/** `app/(app)/chats/[id]/page.tsx` is /chats/:id for the framework; null for a file that is no route. */
export function routeOf(path) {
  if (!/(^|\/)(route|page)\.tsx?$/.test(path)) return null;
  const parts = path.split('/').slice(0, -1);
  const shown = parts
    .filter((part) => !/^(\(.*\)|@.*)$/.test(part))
    .map((part) =>
      part
        .replace(/^\[\[\.\.\.(.+)\]\]$/, ':$1*')
        .replace(/^\[\.\.\.(.+)\]$/, ':$1+')
        .replace(/^\[(.+)\]$/, ':$1'),
    );
  return `/${shown.join('/')}`;
}

export async function logWords(root = ROOT) {
  // Vite's parser reads TypeScript; the web app has it.
  const { parseSync } = await import(createRequire(join(root, 'apps/web/package.json')).resolve('vite'));
  const parse = (file, source) => {
    const { program, errors } = parseSync(file, source);
    if (errors.length > 0) throw new Error(`${file} was not read: ${errors[0].message}`);
    return program;
  };
  const texts = new Map();
  const names = new Set();
  for (const folder of SOURCES) {
    for (const path of filesIn(join(root, folder))) {
      if (!/\.[cm]?tsx?$/.test(path) || isTest(path)) continue;
      const words = wordsOf(parse, path, readFileSync(path, 'utf8'));
      for (const parts of words.texts) texts.set(JSON.stringify(parts), parts);
      for (const name of words.names) names.add(name);
    }
  }
  const app = join(root, 'apps/web/app');
  const routes = new Set([...filesIn(app)].map((path) => routeOf(relative(app, path))).filter(Boolean));
  return { texts: [...texts.values()], names: [...names].sort(), routes: [...routes].sort() };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const words = await logWords();
  writeFileSync(join(ROOT, OUT), JSON.stringify(words));
  console.log(`${words.texts.length} texts, ${words.names.length} error names and ${words.routes.length} routes for the log sender`);
}
