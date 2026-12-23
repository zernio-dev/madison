import { describe, expect, it } from 'vitest';
import { SERIES } from '@/libs/dashboards/chart-style';
import { kindLook } from './brain-look';

const BLUE = SERIES.blue;
const GREEN = SERIES.green;

describe('kindLook', () => {
  it.each([
    ['job', BLUE],
    ['skill', `color-mix(in srgb, ${BLUE} 40%, hsl(var(--card)))`],
    ['core', SERIES.ink],
    ['knowledge', GREEN],
    ['product', `color-mix(in srgb, ${GREEN} 40%, hsl(var(--card)))`],
  ])('colours the %s kind as %s', (kind, colour) => {
    expect(kindLook(kind).colour).toBe(colour);
  });
});
