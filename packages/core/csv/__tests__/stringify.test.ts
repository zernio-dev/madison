import { describe, expect, it } from 'vitest';
import { stringifyCsvRecords } from '..';

const guarded = (value: string | number) => stringifyCsvRecords([[value]], { guardFormulas: true }).slice(0, -2);

describe('stringifyCsvRecords', () => {
  it('quotes a comma, a quote and each kind of line break, and ends each record', () => {
    expect(
      stringifyCsvRecords([
        ['a', 'b,c', 'd"e'],
        ['f\rg', 'h\ni', 7],
      ]),
    ).toBe('a,"b,c","d""e"\r\n"f\rg","h\ni",7\r\n');
  });

  it.each([
    ['=1+1', "'=1+1"],
    ['  -"free bikes"', '"  -""free bikes"""'],
    ['a;=1', "a;'=1"],
    ['a;@x', "a;'@x"],
    ['\t=1', "'\t'=1"],
    ['a\tb', 'a\tb'],
    ['a\n+1', '"a\n\'+1"'],
    ['a\r-1', '"a\r\'-1"'],
    ['-5%', "'-5%"],
    ['a;"=1;b', '"a;\'""=1;b"'],
    ['\uFF1D1+1', "'\uFF1D1+1"],
    ['Budget - old = new', 'Budget - old = new'],
  ])('guards %j wherever a spreadsheet can start a cell', (value, expected) => expect(guarded(value)).toBe(expected));

  it('leaves a number a number, and every text as it is without the guard', () => {
    expect(guarded(-5)).toBe('-5');
    expect(stringifyCsvRecords([['=1']])).toBe('=1\r\n');
  });
});
