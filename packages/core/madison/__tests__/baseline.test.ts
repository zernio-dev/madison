import { describe, expect, it } from 'vitest';
import { medianAndMad } from '../baseline';

describe('medianAndMad', () => {
  it('returns the middle value and the median absolute deviation', () => {
    expect(medianAndMad([1, 9, 3, 7, 5])).toEqual({ median: 5, mad: 2, n: 5 });
    expect(medianAndMad([2, 4])).toEqual({ median: 3, mad: 1, n: 2 });
    expect(medianAndMad([])).toEqual({ median: 0, mad: 0, n: 0 });
  });
});
