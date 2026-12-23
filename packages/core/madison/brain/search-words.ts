import { offBrandWords } from '../detectors/classify-audit-items';

/**
 * The words that mark a search by someone who does not buy. They are in the brain, as a list that people and Madison edit:
 *
 *   ## Who not to pay for
 *   ### Irrelevant search words
 *   - repair manual
 *   - jobs
 *
 * The brain is free text, so only this form counts: one word or phrase on each `- ` line under that heading, up to the next heading of its
 * level or a higher one. A smaller heading is a part of the list, such as one language, and so is a `- ` line with its own list under it. A
 * line that is no such word is left out, never guessed, and counted. Workers-safe: no Node imports.
 */
export const SEARCH_WORDS_FILE = 'knowledge/business/icp.md';
export const PRODUCTS_FILE = 'knowledge/products/INDEX.md';
/** More than any file of a person: a bigger one is not read. */
export const MAX_WORDS_FILE_BYTES = 256 * 1024;

const LIST_TITLE = 'irrelevant search words';
const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^(\s*)(?:[-*+]|\d{1,3}[.)])\s+(\S.*)$/;
const MAX_WORDS = 100;
const MIN_LENGTH = 3;
/** A letter of a script without capitals, such as Chinese or Arabic: two of them are a word already. */
const UNCASED = /\p{Lo}/u;
const MAX_LENGTH = 60;
const MAX_PARTS = 4;
/** Letters, digits and what a search has between them. A line with other signs is a sentence or Markdown, not a word. */
const WORD = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .&'+-]*$/u;

/** Longer than any line of a list or a cell with a name. The patterns below never see a longer one, so no text can make them slow. */
const MAX_LINE = 300;

/** The text without what a page does not show as text: comments, and the examples in a fence. With one spelling of an accent and a quote. */
const shownLines = (markdown: string): string[] => {
  let fenced = false;
  return markdown
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .split(/\r?\n/)
    .filter((line) => {
      if (line.length > MAX_LINE) return false;
      const fence = /^\s{0,3}(?:```|~~~)/.test(line);
      if (fence) fenced = !fenced;
      return !fence && !fenced;
    })
    .map((line) =>
      line
        .normalize('NFC')
        .replace(/[‘’]/g, "'")
        .replace(/[“”«»]/g, '"'),
    );
};

const levelOf = (line: string): number => HEADING.exec(line.trim())?.[1]?.length ?? 0;
const isListHeading = (line: string): boolean => {
  const [, marks = '', title = ''] = HEADING.exec(line.trim()) ?? [];
  return (
    marks.length > 1 &&
    title
      .replace(/[#*_:]/g, '')
      .trim()
      .toLowerCase() === LIST_TITLE
  );
};

const wordOf = (bullet: string): string | null => {
  const text = bullet
    .trim()
    .replace(/[.,;]$/, '')
    .replace(/^["'`*_]{1,3}(?=[^"'`*_])/, '')
    .replace(/(?<=[^"'`*_])["'`*_]{1,3}$/, '')
    .replace(/[.,;]$/, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  const least = UNCASED.test(text) ? 2 : MIN_LENGTH;
  if (text.length < least || text.length > MAX_LENGTH || text.split(' ').length > MAX_PARTS || !WORD.test(text)) return null;
  return text;
};

/** The words of the list, in its order, and how many of its lines are no word. None when the text has no such list, or an empty one. */
export function readSearchWords(markdown: string): { words: string[]; notRead: number } {
  const lines = shownLines(markdown);
  const start = lines.findIndex(isListHeading);
  if (start < 0) return { words: [], notRead: 0 };
  const level = levelOf(lines[start]!);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => levelOf(line) > 0 && levelOf(line) <= level);
  // A heading or a text between two lists ends the first one: null.
  const entries = (end < 0 ? rest : rest.slice(0, end)).flatMap((line) => {
    const [, space, text] = BULLET.exec(line) ?? [];
    if (text) return [{ depth: space!.replace(/\t/g, '    ').length, text }];
    return line.trim() ? [null] : [];
  });
  const bullets = entries.filter((entry) => entry !== null);
  const words = entries.flatMap((entry, index) => {
    // One with its own list under it is a title, such as a language.
    if (!entry || (entries[index + 1]?.depth ?? 0) > entry.depth + 1) return [];
    return wordOf(entry.text) ?? [];
  });
  return { words: [...new Set(words)].slice(0, MAX_WORDS), notRead: bullets.length - words.length };
}

/** The names in the first column of the products table (`knowledge/products/INDEX.md`). */
export function readProductNames(markdown: string): string[] {
  const cells = shownLines(markdown).flatMap((line) => {
    const [before, name, ...others] = line.split('|');
    return before!.trim() === '' && name?.trim() && others.length > 0 ? name.trim() : [];
  });
  // The first row is the head of the table.
  return cells.filter((cell, index) => index > 0 && !/^:?-+:?$/.test(cell));
}

/** With fewer searches than this, a share of them says nothing. */
const MIN_SEARCHES = 20;
const MAX_SHARE = 0.3;

/**
 * The words that a check may use. A word of the company's or a product's own name is left out: people who type it look for the company.
 * So is a word in more than 30% of the searches: it says what the company sells, not who does not buy.
 */
export function usableSearchWords({ words, names, searches }: { words: string[]; names: string[]; searches: string[] }): string[] {
  const different = [...new Set(searches.map((search) => search.trim().toLowerCase()))];
  const isIn = (word: string) => (text: string) => offBrandWords({ text, words: [word] }).length > 0;
  return words.filter(
    (word) =>
      !names.some(isIn(word)) && (different.length < MIN_SEARCHES || different.filter(isIn(word)).length <= different.length * MAX_SHARE),
  );
}
