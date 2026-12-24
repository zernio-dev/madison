#!/usr/bin/env node
/**
 * Looks for private data in a folder that is going to be public: every text file, data files included, and every file name.
 *
 *   node scripts/checks/private-data-check.mjs [--strict] <folder>
 *
 * The words are in private-words.txt. MADISON_PRIVATE_WORDS names a second file with the company's own words, kept out of
 * the public tree. A match on one of those prints its place and category, never the text, so a public log does not show it.
 * The column is the one after escapes such as \\n and %40 are read, so it can be a little off.
 *
 * It reports and passes. With --strict a finding fails (exit 1), and so does a run without the company's words (exit 2).
 * A wrong setting always fails (exit 2).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
/** Their plain text is read (a picture can carry a name). Any other file that is not text is a finding, because nobody can say what it holds. */
const MEDIA = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.woff', '.woff2', '.ttf', '.otf', '.mp4', '.webm']);
const PLACES_SHOWN = 12;
/** The edge of a word. Unlike `\b`, an underscore is an edge too, and a letter with an accent is a letter. */
const EDGE = '(?:(?<=[\\p{L}\\p{N}])(?![\\p{L}\\p{N}])|(?<![\\p{L}\\p{N}])(?=[\\p{L}\\p{N}]))';

export class SettingError extends Error {}

const contentLines = (text) =>
  text
    .split(/\r?\n/)
    .map((line, index) => ({ line: line.trim(), number: index + 1 }))
    .filter(({ line }) => line && !line.startsWith('#'));

/** The words of one list: `[category]` lines, each followed by regular expressions. */
export function parseWords(text, { name, secret }) {
  const words = [];
  let category = null;
  for (const { line, number } of contentLines(text)) {
    const heading = /^\[([\w -]+)\]$/.exec(line);
    if (heading) {
      category = heading[1];
      continue;
    }
    if (!category) throw new SettingError(`${name}:${number}: a word before the first [category]`);
    let pattern;
    try {
      pattern = new RegExp(
        line.normalize('NFC').replace(/\\(.)/gu, (escape, letter) => (letter === 'b' ? EDGE : escape)),
        'giu',
      );
    } catch {
      // Not the error's own text: it repeats the word.
      throw new SettingError(`${name}:${number}: not a valid regular expression`);
    }
    if (''.match(pattern)) throw new SettingError(`${name}:${number}: matches an empty text`);
    words.push({ category, pattern, secret });
  }
  if (words.length === 0) throw new SettingError(`${name} has no words`);
  return words;
}

export function parseAllowed(text, name) {
  return contentLines(text).map(({ line, number }) => {
    const [path, match, reason] = line.split('|').map((part) => part.trim());
    if (!path || !match || !reason)
      throw new SettingError(`${name}:${number}: write path | text | reason (text: an exact text, *, [category] or [category]=text)`);
    return { path, match: match.toLowerCase(), used: false };
  });
}

function filesIn(folder) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return entry.name === '.git' ? [] : filesIn(path);
    return [path];
  });
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', commat: '@' };
const ACCENTS = {
  acute: '\u0301',
  grave: '\u0300',
  uml: '\u0308',
  circ: '\u0302',
  tilde: '\u0303',
  cedil: '\u0327',
  ring: '\u030a',
  caron: '\u030c',
};
const character = (code, otherwise) => (code <= 0x10ffff ? String.fromCodePoint(code) : otherwise);

/** A line as a reader sees it: the escapes of JSON, URLs and HTML are read, and an accent is part of its letter. */
export function plainText(line) {
  return line
    .replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\u\{([0-9a-f]{1,6})\}/gi, (escape, hex) => character(parseInt(hex, 16), escape))
    .replace(/\\x([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\[nrtbf]/g, ' ')
    .replace(/\\(["'/\\])/g, '$1')
    .replace(/(?:%[0-9a-f]{2})+/gi, (encoded) => {
      try {
        return decodeURIComponent(encoded);
      } catch {
        return encoded;
      }
    })
    .replace(/&#x([0-9a-f]{1,6});/gi, (entity, hex) => character(parseInt(hex, 16), entity))
    .replace(/&#(\d{1,7});/g, (entity, code) => character(Number(code), entity))
    .replace(/&(amp|lt|gt|quot|apos|nbsp|commat);/g, (_, name) => ENTITIES[name])
    .replace(/&([a-z])(acute|grave|uml|circ|tilde|cedil|ring|caron);/gi, (_, letter, accent) => letter + ACCENTS[accent.toLowerCase()])
    .replace(/\u00a0/g, ' ')
    .normalize('NFC');
}

/** The ways to read one text. A URL can write a space as `+`. */
function formsOf(raw) {
  const plain = plainText(raw);
  return [plain, plain.replaceAll('+', ' '), raw];
}

const masked = (text, words) => words.filter(({ secret }) => secret).reduce((left, { pattern }) => left.replace(pattern, '***'), text);

/**
 * A match of the company's list can be a whole name (a host, say) or the end of a longer one. `[category]=text` lets pass
 * only that exact text, and only where it stands alone: with no word, dot, dash or slash before it (but `http://` or
 * `https://` may be), and none after it (a full stop that ends a sentence may follow). Only a space, a line end and the
 * marks of the list count as a gap: a tab or a zero-width character does not (a URL ignores them). A subdomain (x.text),
 * a path (text/x), a longer name (text-x) and a port or a query do not stand alone. The text may also name one subdomain of the
 * match in full (`[hosts]=app.text`): then only that subdomain passes, as it is written before the match and standing alone as
 * a whole, so that a deeper subdomain (x.app.text) and every other subdomain still count. After the match it may name one path
 * (`[hosts]=app.text/a/file.mp4`): then only that whole address passes, not the name without the path, another path, the start of
 * a longer one, the address with a query or a `#` part, or with `http://`.
 * It reads only the few characters around the match (a line can be megabytes long): 9 before it, 3 after it, so that the
 * end of the line after a full stop and a carriage return is a real end.
 */
const STANDS_ALONE_BEFORE = /(?:^|[ "'`(<[=,|*])(?:https?:\/\/)?$/i;
const STANDS_ALONE_AFTER = /^(?:\r?$|[ "'`)>\]<,|*]|[.;!?](?:\r?$| ))/;
const standsAlone = (form, index, length) =>
  STANDS_ALONE_BEFORE.test(form.slice(Math.max(0, index - 9), index)) &&
  STANDS_ALONE_AFTER.test(form.slice(index + length, index + length + 3));

/** Host labels, each with its dot: the part of a `[category]=text` entry before the match, when it names a subdomain. */
const LABELS = /^(?:[a-z0-9-]+\.)+$/;
/** The path of a `[category]=text/path` entry. An entry is read in small letters, so only a path in small letters can pass. */
const PATH = /^(?:\/[a-z0-9][a-z0-9._-]*)+$/;

/**
 * Whether a `[category]=name` entry lets this match pass: the match itself, or one subdomain of it named in full, each with the
 * one path that the entry names, if it names one. It must stand alone.
 */
function namedPasses(match, { category, text, form, index, length }) {
  const head = `[${category}]=`;
  if (!match.startsWith(head)) return false;
  const whole = match.slice(head.length);
  const slash = whole.indexOf('/');
  const name = slash < 0 ? whole : whole.slice(0, slash);
  const tail = slash < 0 ? '' : whole.slice(slash);
  if (tail && !PATH.test(tail)) return false;
  // A host has no capital letters of its own, a path does: it must be the same letter for letter.
  if (form.slice(index + length, index + length + tail.length) !== tail) return false;
  const labels = name.slice(0, name.length - text.length);
  const start = index - labels.length;
  if (tail && /http:\/\/$/i.test(form.slice(Math.max(0, start - 7), Math.max(0, start)))) return false;
  if (name === text) return standsAlone(form, index, length + tail.length);
  if (!name.endsWith(text) || !LABELS.test(labels)) return false;
  return start >= 0 && form.slice(start, index).toLowerCase() === labels && standsAlone(form, start, labels.length + length + tail.length);
}

/** An entry lets pass one exact text or `*` of the public list, or a `[category]` of the company's list, or one exact name of it that stands alone. */
const lets = (entry, { path, category, secret, text, form, index, length }) =>
  entry.path === path &&
  (secret
    ? entry.match === `[${category}]` || namedPasses(entry.match, { category, text, form, index, length })
    : entry.match === '*' || entry.match === text);

/**
 * Every match in the folder: { path, category, place, text }. For a word of the company's list, `text` is null, and the
 * word is masked in `path`.
 */
export function findPrivateData({ folder, words, allowed = [] }) {
  const findings = [];
  // Texts in which no word matched. The same text again has no match either, so it is not read again: many lines are equal.
  const clean = new Set();
  for (const file of filesIn(folder).sort()) {
    const path = relative(folder, file).split(sep).join('/');
    // A name can hold the word in an escaped form, such as %40. Then the plain form is shown, masked.
    const [plainPath, spacedPath] = formsOf(path);
    const shown =
      [spacedPath, plainPath, path].map((form) => ({ form, text: masked(form, words) })).find(({ form, text }) => text !== form)?.text ??
      path;
    // `raws` are readings of the same text. `seen` drops a word that an earlier call with the same `seen` found.
    const look = (raws, placeOf, seen) => {
      if (raws.every((raw) => clean.has(raw))) return;
      // Each form once: for most lines all of them are the same text.
      const forms = [...new Set(raws.flatMap(formsOf))];
      let matched = false;
      for (const { category, pattern, secret } of words) {
        const found = forms.map((form) => ({ form, matches: [...form.matchAll(pattern)] })).find(({ matches }) => matches.length > 0);
        if (found) matched = true;
        for (const match of found?.matches ?? []) {
          const text = match[0].toLowerCase();
          const place = { form: found.form, index: match.index, length: match[0].length };
          const pass = allowed.find((entry) => lets(entry, { path, category, secret, text, ...place }));
          // With a `[category]=text` entry the verdict is part of the key: a later hit of the same text in a longer name must still count.
          const named = secret && allowed.some((entry) => entry.path === path && entry.match.startsWith(`[${category}]=`));
          const key = `${category} ${text}${named ? ` ${Boolean(pass)}` : ''}`;
          if (seen?.has(key)) continue;
          seen?.add(key);
          if (pass) pass.used = true;
          else findings.push({ path: shown, category, place: placeOf(match.index), text: secret ? null : text });
        }
      }
      if (!matched) for (const raw of raws) clean.add(raw);
    };
    look([path], () => 'file name');
    const bytes = readFileSync(file);
    if (MEDIA.has(extname(path).toLowerCase())) {
      // The byte after a name can look like a letter with an accent, so the plain runs are read first.
      const latin = bytes.toString('latin1');
      const runs = [
        latin.match(/[\x20-\x7e]{4,}/g),
        latin.match(/[\x20-\x7e\xa0-\xff]{4,}/g),
        bytes.toString('utf8').match(/[^\p{Cc}\ufffd]{4,}/gu),
      ];
      const seen = new Set();
      for (const run of runs.flatMap((found) => found ?? [])) look([run], () => 'inside the file', seen);
      continue;
    }
    if (bytes.includes(0)) {
      findings.push({ path: shown, category: 'unreadable', place: 'not a text file', text: null });
      continue;
    }
    // A line that is not good UTF-8 is read as Latin-1 too.
    const latinLines = bytes.toString('latin1').split('\n');
    bytes
      .toString('utf8')
      .split('\n')
      .forEach((line, index) =>
        look(line.includes('\ufffd') ? [line, latinLines[index]] : [line], (column) => `${index + 1}:${column + 1}`),
      );
  }
  return findings;
}

const count = (items, keyOf) =>
  [...items.reduce((counts, item) => counts.set(keyOf(item), (counts.get(keyOf(item)) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1]);

export function report(findings) {
  const lines = [];
  for (const [path] of count(findings, (finding) => finding.path)) {
    lines.push(path);
    const inFile = findings.filter((finding) => finding.path === path);
    for (const [label, total] of count(inFile, ({ category, text }) => (text ? `${category} (${text})` : category))) {
      const places = inFile.filter(({ category, text }) => (text ? `${category} (${text})` : category) === label).map(({ place }) => place);
      const more = places.length > PLACES_SHOWN ? ` and ${places.length - PLACES_SHOWN} more` : '';
      lines.push(`  ${label}: ${total}, at ${places.slice(0, PLACES_SHOWN).join(', ')}${more}`);
    }
  }
  const files = new Set(findings.map((finding) => finding.path)).size;
  lines.push('', `Private data: ${findings.length} findings in ${files} files.`);
  for (const [category, total] of count(findings, (finding) => finding.category)) lines.push(`  ${category}: ${total}`);
  return lines.join('\n');
}

function readList(path, name) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    throw new SettingError(`cannot read ${name}`);
  }
}

function main(args) {
  const strict = args.includes('--strict');
  const folders = args.filter((arg) => arg !== '--strict');
  if (folders.length !== 1 || folders[0].startsWith('-')) throw new SettingError('usage: private-data-check.mjs [--strict] <folder>');
  const words = parseWords(readList(join(HERE, 'private-words.txt'), 'private-words.txt'), { name: 'private-words.txt', secret: false });
  const own = process.env.MADISON_PRIVATE_WORDS;
  if (own) words.push(...parseWords(readList(own, 'the file in MADISON_PRIVATE_WORDS'), { name: 'MADISON_PRIVATE_WORDS', secret: true }));
  else if (strict) throw new SettingError("--strict needs the company's words: set MADISON_PRIVATE_WORDS");
  else console.log('MADISON_PRIVATE_WORDS is not set: looking for hosting words only.');
  const allowed = parseAllowed(readList(join(HERE, 'private-data-allow.txt'), 'private-data-allow.txt'), 'private-data-allow.txt');

  const folder = resolve(folders[0]);
  if (!existsSync(folder)) throw new SettingError('the folder does not exist');
  const findings = findPrivateData({ folder, words, allowed });
  console.log(report(findings));
  for (const { path, match } of allowed.filter((entry) => !entry.used && existsSync(join(folder, entry.path))))
    console.log(`private-data-allow.txt: "${match}" in ${path} matches nothing now; remove the line.`);
  if (findings.length > 0 && !strict) console.log('Report only: with --strict this fails.');
  return findings.length > 0 && strict ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof SettingError)) throw error;
    console.error(`private-data-check: ${error.message}`);
    process.exitCode = 2;
  }
}
