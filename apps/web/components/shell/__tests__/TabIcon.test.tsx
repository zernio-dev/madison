// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { CAT_VIEW_BOX, CatMark, TabIcon, TAB_ICON_PATH } from '../MadisonMark';

afterEach(cleanup);

const icon = readFileSync(join(__dirname, '../../../app/icon.svg'), 'utf8');

describe('TabIcon', () => {
  it('draws the browser tab icon: the same path bytes, tile and colours as app/icon.svg', () => {
    expect(icon).toContain(` d="${TAB_ICON_PATH}"`);
    const { container } = render(<TabIcon />);
    expect(container.querySelector('path')?.getAttribute('d')).toBe(TAB_ICON_PATH);
    expect(container.querySelector('path')?.getAttribute('fill')).toBe('#fff');
    expect(container.querySelector('rect')?.getAttribute('fill')).toBe('#1a1a1a');
    expect(container.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 611.59 611.59');
    expect(icon).toContain('viewBox="0 0 611.59 611.59"');
  });
});

describe('CatMark', () => {
  it('draws only the cat of app/icon.svg: the same path bytes, no tile, in the text colour', () => {
    const { container } = render(<CatMark />);
    const path = container.querySelector('path')?.getAttribute('d') ?? '';
    expect(icon).toContain(` d="${path}"`);
    expect(path).toBe(TAB_ICON_PATH);
    expect(container.querySelector('path')?.getAttribute('fill')).toBe('currentColor');
    expect(container.querySelector('rect')).toBeNull();
    expect(container.querySelector('svg')?.getAttribute('viewBox')).toBe(CAT_VIEW_BOX);
  });
});
