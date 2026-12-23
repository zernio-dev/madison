// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { usePins } from './use-pins';
import { useSeen } from './use-seen';

const CHAT = '65f0000000000000000000ab';
const listed = [{ id: CHAT, lastSeq: 4 }];

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});
const pinsOf = (userId: string) => renderHook(() => usePins(userId)).result;
const seenOf = (userId: string) => renderHook(() => useSeen({ userId, listed, openId: null, openSeq: 0 })).result;

it('keeps the pins and the unread marks of each person of this browser apart', () => {
  const pins = pinsOf('ana');
  act(() => pins.current.toggle(CHAT));
  const seen = seenOf('ana');
  act(() => seen.current.markUnread(CHAT));

  expect(pinsOf('bo').current.pinned).toEqual([]);
  expect(seenOf('bo').current.isMarked(CHAT)).toBe(false);
  expect(pinsOf('ana').current.pinned).toEqual([CHAT]);
  expect(seenOf('ana').current.isMarked(CHAT)).toBe(true);
});

it('gives what the browser kept with no person to the first person who opens the chat, once', () => {
  window.localStorage.setItem('madison.chat.pins', JSON.stringify([CHAT]));
  window.localStorage.setItem('madison.chat.seen', JSON.stringify({ [CHAT]: 2 }));
  expect(pinsOf('ana').current.pinned).toEqual([CHAT]);
  expect(seenOf('ana').current.seen).toEqual({ [CHAT]: 2 });
  expect(pinsOf('bo').current.pinned).toEqual([]);
  expect(seenOf('bo').current.seen).toEqual({ [CHAT]: 4 });
});
