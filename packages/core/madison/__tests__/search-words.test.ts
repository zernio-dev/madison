import { describe, expect, it } from 'vitest';

import { readProductNames, readSearchWords as read, usableSearchWords } from '../brain/search-words';

const readSearchWords = (markdown: string) => read(markdown).words;

const ICP = (list: string) =>
  `---\ntitle: Who buys\n---\n\n# Who buys\n\n- not a word\n\n## Who not to pay for\n\nPeople who look for work.\n\n### Irrelevant search words\n${list}\n\n## Good and poor leads\n\n- good lead\n`;

describe('readSearchWords', () => {
  it('reads one word or phrase on each line of the list, and nothing from the rest of the file', () => {
    expect(readSearchWords(ICP('\n- Repair  Manual\n* jobs\n- `free`\n- **diy**\n- jobs\n'))).toEqual([
      'repair manual',
      'jobs',
      'free',
      'diy',
    ]);
    expect(readSearchWords(ICP('- año nuevo\n- how-to\n- do it yourself').replaceAll('\n', '\r\n'))).toEqual([
      'año nuevo',
      'how-to',
      'do it yourself',
    ]);
  });

  it('gives none without a list, and with an empty one', () => {
    expect(readSearchWords(ICP(''))).toEqual([]);
    expect(readSearchWords('# Who buys\n\n## Who not to pay for\n\n- jobs\n')).toEqual([]);
    expect(readSearchWords('')).toEqual([]);
  });

  it('leaves out what is no word: a sentence, a link, a table, a comment, an example, something too short or too long', () => {
    const list = [
      '- people who look for a free tool',
      '- [jobs](https://example.com)',
      '| hiring |',
      'salary',
      '- ab',
      `- ${'x'.repeat(61)}`,
      '- .*',
      '<!-- - secret -->',
      '```',
      '- fenced',
      '```',
      '- courses',
    ].join('\n');
    expect(readSearchWords(ICP(list))).toEqual(['courses']);
  });

  it('reads a list in parts, one for each language, and ends at the next heading of its level', () => {
    const list = '#### English\n- jobs\n\n#### Spanish\n- empleo\n\n### Other people\n- no word of the list';
    expect(readSearchWords(ICP(list))).toEqual(['jobs', 'empleo']);
  });

  it('knows the heading as people write it', () => {
    for (const heading of ['### Irrelevant search words:', '### **Irrelevant search words**', '## irrelevant Search Words ##'])
      expect(readSearchWords(`# Who buys\n${heading}\n- jobs\n`)).toEqual(['jobs']);
    expect(readSearchWords('# Irrelevant search words\n- jobs\n')).toEqual([]);
    expect(readSearchWords('### Irrelevant search words of last year\n- jobs\n')).toEqual([]);
  });

  it('reads the words of every language, with the signs that a text program puts there', () => {
    const list = ['“repair manual”', 'women’s jobs', 'jobs.', '"free",', 'नौकरी', 'ตำแหน่งงาน', 'categori\u0301a', '求人'];
    expect(readSearchWords(ICP(list.map((word) => `- ${word}`).join('\n')))).toEqual([
      'repair manual',
      "women's jobs",
      'jobs',
      'free',
      'नौकरी',
      'ตำแหน่งงาน',
      'categoría',
      '求人',
    ]);
  });

  it('reads a list under a line, and a list with numbers', () => {
    expect(read(ICP('- English\n\n    - jobs\n    - free\n- Spanish\n\t- empleo\n- diy'))).toEqual({
      words: ['jobs', 'free', 'empleo', 'diy'],
      notRead: 2,
    });
    // The next list starts further to the right: the last word before it is no title.
    for (const between of ['#### Spanish', 'And in Spanish:'])
      expect(read(ICP(`- jobs\n- free\n\n${between}\n\n  - empleo\n  - gratis`))).toEqual({
        words: ['jobs', 'free', 'empleo', 'gratis'],
        notRead: 0,
      });
    expect(readSearchWords(ICP('1. jobs\n2) salary'))).toEqual(['jobs', 'salary']);
  });

  it('says how many lines of the list are no word', () => {
    expect(read(ICP('- jobs\n- people who look for a free tool\n- ab\n- jobs'))).toEqual({ words: ['jobs'], notRead: 2 });
    expect(read('# Who buys\n- one of many\n')).toEqual({ words: [], notRead: 0 });
  });

  it('takes 100 words at most', () => {
    expect(readSearchWords(ICP(Array.from({ length: 150 }, (_, index) => `- word ${index}`).join('\n')))).toHaveLength(100);
  });
});

describe('a file that is made to be slow', () => {
  it('is read in no time, whatever its lines are', () => {
    const size = 60_000;
    const lines = [
      `- ${'*'.repeat(size)}x`,
      `|${' '.repeat(size)}x`,
      `- ${'a '.repeat(size)}`,
      `### ${' '.repeat(size)}x`,
      '<!--'.repeat(size),
      '\u0301\u0323'.repeat(130_000),
    ];
    const start = performance.now();
    for (const line of lines) {
      expect(readSearchWords(ICP(`- jobs\n${line}`)).slice(0, 1)).toEqual(['jobs']);
      readProductNames(line);
    }
    // Many lines of the longest length that is read.
    readSearchWords(
      ICP(
        Array(800)
          .fill(`- ${'*'.repeat(297)}x`.slice(0, 300))
          .join('\n'),
      ),
    );
    readProductNames(
      Array(800)
        .fill(`|${' '.repeat(298)}x`)
        .join('\n'),
    );
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('usableSearchWords', () => {
  const searches = (count: number, text: string) => Array.from({ length: count }, (_, index) => `${text} ${index}`);

  it('never uses a word of the name of the company or of a product', () => {
    const names = ['Acme Free Bikes', ...readProductNames('| product | file |\n| --- | :--: |\n| Repair kit | `a.md` |')];
    expect(usableSearchWords({ words: ['free', 'acme', 'repair', 'jobs', 'product'], names, searches: [] })).toEqual(['jobs', 'product']);
  });

  it('leaves out a word in more than 30% of the searches, when there are enough to say it', () => {
    const week = [...searches(7, 'bike shop'), ...searches(13, 'other')];
    expect(usableSearchWords({ words: ['bike', 'other', 'jobs'], names: [], searches: week })).toEqual(['jobs']);
    expect(usableSearchWords({ words: ['bike'], names: [], searches: [...searches(6, 'bike shop'), ...searches(14, 'other')] })).toEqual([
      'bike',
    ]);
    expect(usableSearchWords({ words: ['bike'], names: [], searches: searches(19, 'bike shop') })).toEqual(['bike']);
    // The same search in many ad groups is one search.
    expect(usableSearchWords({ words: ['bike'], names: [], searches: [...Array(50).fill('bike shop'), ...searches(20, 'other')] })).toEqual(
      ['bike'],
    );
  });
});
