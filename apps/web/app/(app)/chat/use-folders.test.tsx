// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { useFolders } from './use-folders';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});
/** The names that a person sees who opens the chat in this browser. */
const namesOf = (userId: string) => renderHook(() => useFolders(userId)).result.current.folders.map(({ name }) => name);

it('keeps the folders of each person of this browser apart', () => {
  const { result } = renderHook(() => useFolders('ana'));
  act(() => void result.current.create('Launch'));
  expect(namesOf('bo')).toEqual([]);
  expect(namesOf('ana')).toEqual(['Launch']);
});

it('gives a list kept with no person to the first person who opens the chat, once', () => {
  window.localStorage.setItem(
    'madison.chat.folders',
    JSON.stringify({ folders: [{ id: 'f1', name: 'Before', open: true }], placed: { c1: 'f1' } }),
  );
  expect(renderHook(() => useFolders('ana')).result.current.folderOf('c1')).toBe('f1');
  expect(namesOf('bo')).toEqual([]);
  expect(namesOf('ana')).toEqual(['Before']);
});
