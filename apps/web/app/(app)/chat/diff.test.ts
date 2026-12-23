import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff } from './diff';

const GIT_DIFF = [
  'diff --git a/knowledge/data-sources/INDEX.md b/knowledge/data-sources/INDEX.md',
  'index 1111111..2222222 100644',
  '--- a/knowledge/data-sources/INDEX.md',
  '+++ b/knowledge/data-sources/INDEX.md',
  '@@ -48,4 +48,4 @@ Read the row that matches the question.',
  ' ',
  ' Facts staff have stated, with date and who.',
  ' ',
  '-- (none yet)',
  '+- Brand campaign target CPA: 50 EUR.',
  '\\ No newline at end of file',
  '',
].join('\n');

describe('parseUnifiedDiff', () => {
  it('drops the file header and the heading git appends to the hunk range, and numbers both sides', () => {
    const [hunk, ...rest] = parseUnifiedDiff(GIT_DIFF);
    expect(rest).toEqual([]);
    expect(hunk.header).toBe('@@ -48,4 +48,4 @@');
    expect(hunk.lines.map((l) => [l.kind, l.oldNo, l.newNo, l.text])).toEqual([
      ['context', 48, 48, ''],
      ['context', 49, 49, 'Facts staff have stated, with date and who.'],
      ['context', 50, 50, ''],
      ['del', 51, null, '- (none yet)'],
      ['add', null, 51, '- Brand campaign target CPA: 50 EUR.'],
    ]);
  });

  it('splits several hunks and counts each from its own header', () => {
    const hunks = parseUnifiedDiff('@@ -1,2 +1,2 @@\n-a\n+b\n c\n@@ -10,1 +10,2 @@\n d\n+e\n');
    expect(hunks).toHaveLength(2);
    expect(hunks[1].lines.map((l) => [l.kind, l.oldNo, l.newNo])).toEqual([
      ['context', 10, 10],
      ['add', null, 11],
    ]);
  });

  it('accepts a bare listing without hunk headers, leaving line numbers empty', () => {
    const [hunk] = parseUnifiedDiff('-- (none yet)\n+- Brand campaign target CPA: 50 EUR');
    expect(hunk.header).toBe('');
    expect(hunk.lines).toEqual([
      { kind: 'del', text: '- (none yet)', oldNo: null, newNo: null },
      { kind: 'add', text: '- Brand campaign target CPA: 50 EUR', oldNo: null, newNo: null },
    ]);
  });

  it('returns nothing for an empty diff', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
  });
  it("keeps a removed `-- ` line and an added `++ ` line inside a hunk, and still drops the next file's header", () => {
    const diff = [
      '--- a/recipes.md',
      '+++ b/recipes.md',
      '@@ -1,2 +1,2 @@',
      '--- Madrid days',
      '+++ counts in Madrid days',
      ' SELECT 1;',
      'diff --git a/b.md b/b.md',
      '--- a/b.md',
      '+++ b/b.md',
      '@@ -3 +3 @@',
      '-old',
      '+new',
    ].join('\n');
    const [first, second] = parseUnifiedDiff(diff);
    expect(first.lines.map((l) => [l.kind, l.oldNo, l.newNo, l.text])).toEqual([
      ['del', 1, null, '-- Madrid days'],
      ['add', null, 1, '++ counts in Madrid days'],
      ['context', 2, 2, 'SELECT 1;'],
    ]);
    expect(second.lines.map((l) => [l.kind, l.oldNo, l.newNo, l.text])).toEqual([
      ['del', 3, null, 'old'],
      ['add', null, 3, 'new'],
    ]);
  });
});
