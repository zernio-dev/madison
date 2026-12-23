// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { CAT_EYES, CAT_HEAD, CAT_VIEW_BOX, CatMark, TAB_ICON_PATH } from '../MadisonMark';

afterEach(cleanup);

const icon = readFileSync(join(__dirname, '../../../app/icon.svg'), 'utf8');

describe('the cat in its parts', () => {
  it('is the head and two eyes of the tab icon, with no byte changed', () => {
    expect(icon).toContain(` d="${TAB_ICON_PATH}"`);
    expect(CAT_EYES).toHaveLength(2);
    expect([CAT_HEAD, ...CAT_EYES].join('')).toBe(TAB_ICON_PATH);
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
