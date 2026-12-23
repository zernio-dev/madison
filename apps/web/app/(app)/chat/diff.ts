/** A unified diff (as `git diff` prints it) split into hunks and lines for rendering. */

type DiffLineKind = 'context' | 'add' | 'del';

export interface DiffLine {
  kind: DiffLineKind;
  /** The line without its leading marker. */
  text: string;
  /** Line numbers in the old and new file; null for a side the line is not on, or when the diff has no hunk headers. */
  oldNo: number | null;
  newNo: number | null;
}

export interface DiffHunk {
  /** The `@@ -a,b +c,d @@` range, or '' for a diff without one. */
  header: string;
  lines: DiffLine[];
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const NO_NEWLINE = '\\ No newline';
const SKIPPED =
  /^(diff --git |index |--- |\+\+\+ |\\ No newline|old mode |new mode |new file mode |deleted file mode |similarity index |rename from |rename to )/;

/**
 * Splits a unified diff into hunks. File headers are dropped: the caller already shows the path. Tolerates a bare `+`/`-` listing with no hunk header.
 * The heading git appends after the range (its nearest earlier line starting with a letter) is dropped too: in prose it reads as a line of the file.
 */
export function parseUnifiedDiff(diff: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  if (diff.trim() === '') return hunks;
  let current: DiffHunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  let numbered = false;
  // Lines a hunk header announced that have not come yet. Until they have, a line is content even when it starts with
  // `--- ` or `+++ ` (a removed `-- comment`), not a file header.
  let oldLeft = 0;
  let newLeft = 0;
  for (const raw of diff.replace(/\n$/, '').split('\n')) {
    const hunk = HUNK.exec(raw);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[3]);
      oldLeft = Number(hunk[2] ?? 1);
      newLeft = Number(hunk[4] ?? 1);
      numbered = true;
      current = { header: hunk[0], lines: [] };
      hunks.push(current);
      continue;
    }
    const inHunk = oldLeft > 0 || newLeft > 0;
    if (raw.startsWith(NO_NEWLINE) || (!inHunk && SKIPPED.test(raw))) continue;
    if (!current) {
      current = { header: '', lines: [] };
      hunks.push(current);
    }
    const marker = raw[0];
    const text = raw.slice(1);
    if (marker === '+') {
      current.lines.push({ kind: 'add', text, oldNo: null, newNo: numbered ? newNo : null });
      newNo += 1;
      newLeft -= 1;
    } else if (marker === '-') {
      current.lines.push({ kind: 'del', text, oldNo: numbered ? oldNo : null, newNo: null });
      oldNo += 1;
      oldLeft -= 1;
    } else {
      current.lines.push({
        kind: 'context',
        text: marker === ' ' ? text : raw,
        oldNo: numbered ? oldNo : null,
        newNo: numbered ? newNo : null,
      });
      oldNo += 1;
      newNo += 1;
      oldLeft -= 1;
      newLeft -= 1;
    }
  }
  return hunks.filter((h) => h.lines.length > 0);
}
