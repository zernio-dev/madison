// Workers-safe: no node imports. What a cloud chat staged: its working copy of the brain against the files it copied, in the
// same shape as madison-agentd's git staging (apps/server/src/staging.ts StagedFile), so that the chat's staged card works the
// same in both modes. Approve publishes it to the R2 store (changeOf); reject copies the base back into the working copy.

import { checkBrainPath } from './paths';
import type { BrainChange } from './types';

export type StagedStatus = 'modified' | 'added' | 'deleted';
export type StagedFile = { path: string; status: StagedStatus; additions: number; deletions: number; diff: string };

/** One file as the chat's working copy started from it: its bytes and its R2 version. */
export type BaseFile = { data: Uint8Array; etag: string };

/** The longest diff kept per file, as madison-agentd keeps it. */
const DIFF_MAX = 20_000;
/** Past this many cells of the table (changed lines before × after), the changed part is shown as all removed and all added: the table would take too much memory in a Worker. */
const MAX_DIFF_CELLS = 4_000_000;
/** Past this size on one side, a file gets no diff: its lines alone would take too much memory. */
const MAX_DIFF_BYTES = 1024 * 1024;

const CUT = '\n… (truncated)';
const clip = (diff: string): string => (diff.length > DIFF_MAX ? `${diff.slice(0, DIFF_MAX)}${CUT}` : diff);
/** True when a diff of `stagedFiles` shows the whole change: not cut, and not the line of a binary or a too big file. */
export const isWholeDiff = (diff: string): boolean => diff.startsWith('--- ') && !diff.endsWith(CUT);
const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, i) => byte === b[i]);

/** The text of a file, or null for one that is not plain UTF-8 text. */
export function textOf(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

const linesOf = (text: string): string[] => (text === '' ? [] : text.replace(/\n$/, '').split('\n'));

/** The edit script of two line lists (longest common subsequence): each line kept, removed or added, in order. */
function editScript(a: string[], b: string[]): Array<{ op: ' ' | '-' | '+'; line: string }> {
  // Common start and end first: most edits change a few lines of a long file.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  const around = (middle: Array<{ op: ' ' | '-' | '+'; line: string }>) => [
    ...a.slice(0, start).map((line) => ({ op: ' ' as const, line })),
    ...middle,
    ...a.slice(endA).map((line) => ({ op: ' ' as const, line })),
  ];
  if ((x.length + 1) * (y.length + 1) > MAX_DIFF_CELLS)
    return around([...x.map((line) => ({ op: '-' as const, line })), ...y.map((line) => ({ op: '+' as const, line }))]);
  const width = y.length + 1;
  const table = new Uint32Array((x.length + 1) * width);
  for (let i = x.length - 1; i >= 0; i -= 1)
    for (let j = y.length - 1; j >= 0; j -= 1)
      table[i * width + j] =
        x[i] === y[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
  const middle: Array<{ op: ' ' | '-' | '+'; line: string }> = [];
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      middle.push({ op: ' ', line: x[i]! });
      i += 1;
      j += 1;
    } else if (i < x.length && (j === y.length || table[(i + 1) * width + j]! >= table[i * width + j + 1]!)) {
      // Removed lines before added ones, as git shows them.
      middle.push({ op: '-', line: x[i]! });
      i += 1;
    } else {
      middle.push({ op: '+', line: y[j]! });
      j += 1;
    }
  }
  return around(middle);
}

/** A unified diff of one file (three lines of context), with its counts, as `git diff` shows it. */
function unifiedDiff(path: string, before: string | null, after: string | null): { diff: string; additions: number; deletions: number } {
  const a = linesOf(before ?? '');
  const b = linesOf(after ?? '');
  const script = editScript(a, b);
  const additions = script.filter((step) => step.op === '+').length;
  const deletions = script.filter((step) => step.op === '-').length;
  const out = [`--- ${before === null ? '/dev/null' : `a/${path}`}`, `+++ ${after === null ? '/dev/null' : `b/${path}`}`];
  const changes = script.map((step, index) => (step.op === ' ' ? -1 : index)).filter((index) => index >= 0);
  // The line numbers before each step, counted once: the hunks read them, not the script again.
  const oldAt = new Uint32Array(script.length + 1);
  const newAt = new Uint32Array(script.length + 1);
  oldAt[0] = 1;
  newAt[0] = 1;
  script.forEach((step, index) => {
    oldAt[index + 1] = oldAt[index]! + (step.op !== '+' ? 1 : 0);
    newAt[index + 1] = newAt[index]! + (step.op !== '-' ? 1 : 0);
  });
  let hunkStart = 0;
  let length = 0;
  while (hunkStart < changes.length && length <= DIFF_MAX) {
    let hunkEnd = hunkStart;
    while (hunkEnd + 1 < changes.length && changes[hunkEnd + 1]! - changes[hunkEnd]! <= 7) hunkEnd += 1;
    const from = Math.max(0, changes[hunkStart]! - 3);
    const to = Math.min(script.length, changes[hunkEnd]! + 4);
    const oldLine = oldAt[from]!;
    const newLine = newAt[from]!;
    const body = script.slice(from, to);
    const oldCount = body.filter((step) => step.op !== '+').length;
    const newCount = body.filter((step) => step.op !== '-').length;
    out.push(`@@ -${oldCount === 0 ? oldLine - 1 : oldLine},${oldCount} +${newCount === 0 ? newLine - 1 : newLine},${newCount} @@`);
    for (const step of body) {
      out.push(`${step.op}${step.line}`);
      length += step.line.length + 2;
    }
    hunkStart = hunkEnd + 1;
  }
  return { diff: clip(out.join('\n')), additions, deletions };
}

/**
 * What the chat changed: its working copy (`working`, path to bytes) against the files it started from (`base`). Paths that are
 * not brain paths are refused, as a publish would refuse them. Sorted by path.
 */
export function stagedFiles(base: ReadonlyMap<string, BaseFile>, working: ReadonlyMap<string, Uint8Array>): StagedFile[] {
  const out: StagedFile[] = [];
  for (const path of new Set([...base.keys(), ...working.keys()])) {
    checkBrainPath(path);
    const before = base.get(path)?.data ?? null;
    const after = working.get(path) ?? null;
    if (before && after && sameBytes(before, after)) continue;
    const status: StagedStatus = before === null ? 'added' : after === null ? 'deleted' : 'modified';
    if ((before?.length ?? 0) > MAX_DIFF_BYTES || (after?.length ?? 0) > MAX_DIFF_BYTES) {
      out.push({ path, status, additions: 0, deletions: 0, diff: `File ${path} ${status}: too big to show a diff` });
      continue;
    }
    const beforeText = before === null ? null : textOf(before);
    const afterText = after === null ? null : textOf(after);
    if ((before !== null && beforeText === null) || (after !== null && afterText === null)) {
      out.push({ path, status, additions: 0, deletions: 0, diff: `Binary file ${path} ${status}` });
      continue;
    }
    out.push({ path, status, ...unifiedDiff(path, beforeText, afterText) });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The publish of what the chat staged, over the versions it started from: a file changed meanwhile is a conflict. */
export function changeOf(
  base: ReadonlyMap<string, BaseFile>,
  working: ReadonlyMap<string, Uint8Array>,
  staged: StagedFile[],
  meta: Pick<BrainChange, 'author' | 'subject' | 'source' | 'sessionId'>,
): BrainChange {
  const writes: BrainChange['writes'] = [];
  const deletes: string[] = [];
  const versions: BrainChange['base'] = {};
  for (const file of staged) {
    versions[file.path] = base.get(file.path)?.etag ?? null;
    if (file.status === 'deleted') deletes.push(file.path);
    else writes.push({ path: file.path, data: working.get(file.path)! });
  }
  return { writes, deletes, base: versions, ...meta };
}
