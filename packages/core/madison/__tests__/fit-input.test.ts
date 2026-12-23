import { describe, expect, it } from 'vitest';
import { fitJobInput } from '../jobs/fit-input';

const finding = (id: number) => ({ id, detail: 'x'.repeat(100) });
const change = (at: number) => ({ at, text: 'y'.repeat(50) });
const input = (findings: number, staff: number, google: number) => ({
  account: { customerId: '1' },
  findings: Array.from({ length: findings }, (_, id) => finding(id)),
  changes: { staff: Array.from({ length: staff }, (_, at) => change(at)), google: Array.from({ length: google }, (_, at) => change(at)) },
});
const size = (value: unknown) => JSON.stringify(value).length;

describe('fitJobInput', () => {
  it('returns an input under the cap as it was', () => {
    const given = input(3, 2, 2);
    expect(fitJobInput({ input: given, maxChars: size(given) })).toEqual({ input: given, trimmed: [] });
  });
  it('cuts the changes to 5 per origin first, and stops there when that is enough', () => {
    const given = input(10, 50, 5);
    const { input: fitted, trimmed } = fitJobInput({ input: given, maxChars: size(input(10, 5, 5)) });
    expect(fitted.changes.staff).toHaveLength(5);
    expect(fitted.changes.google).toHaveLength(5);
    expect(fitted.findings).toHaveLength(10);
    expect(trimmed).toEqual(['changes.staff 50 -> 5']);
  });
  it('then halves the findings from the end until it fits', () => {
    const given = input(100, 30, 30);
    const { input: fitted, trimmed } = fitJobInput({ input: given, maxChars: size(input(30, 5, 5)) });
    expect(fitted.findings.map((row) => row.id)).toEqual(Array.from({ length: 25 }, (_, id) => id));
    expect(trimmed).toEqual(['changes.staff 30 -> 5', 'changes.google 30 -> 5', 'findings 100 -> 50', 'findings 50 -> 25']);
    expect(given.findings).toHaveLength(100);
  });
  it('runs out of findings rather than loop forever when the rest is still too large', () => {
    const given = { ...input(3, 0, 0), big: 'z'.repeat(5_000) };
    const { input: fitted, trimmed } = fitJobInput({ input: given, maxChars: 100 });
    expect(fitted.findings).toEqual([]);
    expect(fitted.big).toHaveLength(5_000);
    expect(trimmed).toEqual(['findings 3 -> 1', 'findings 1 -> 0']);
  });
  it('halves the items of a keyword audit once the findings are gone', () => {
    const given = { ...input(2, 0, 0), items: Array.from({ length: 40 }, (_, id) => finding(id)) };
    const { input: fitted, trimmed } = fitJobInput({
      input: given,
      maxChars: size({ ...input(0, 0, 0), items: given.items.slice(0, 10) }),
    });
    expect(fitted.findings).toEqual([]);
    expect(fitted.items).toHaveLength(10);
    expect(trimmed).toEqual(['findings 2 -> 1', 'findings 1 -> 0', 'items 40 -> 20', 'items 20 -> 10']);
  });
  it('leaves an input that already fits alone, with nothing trimmed, whatever shape it has', () => {
    const report = { date: '2026-10-10', campaigns: [finding(1)], findings: undefined };
    expect(fitJobInput({ input: report, maxChars: 100_000 })).toEqual({ input: report, trimmed: [] });
  });
});
