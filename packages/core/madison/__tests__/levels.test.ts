import { expect, it } from 'vitest';

import { ACCESS_LEVELS, hasRight, levelOf, rightsOf, ROLE_OF_LEVEL } from '../members/levels';

it('gives each role its rights, and nothing to a person out of the workspace or to a role of a newer Madison', () => {
  const rights = (role: string | null) => [hasRight(role, 'chat'), hasRight(role, 'approve')];
  expect(rights('owner')).toEqual([true, true]);
  expect(rights('approver')).toEqual([true, true]);
  expect(rights('member')).toEqual([true, false]);
  expect(rights('admin')).toEqual([true, false]);
  for (const none of ['viewer', 'boss', 'constructor', '', null]) expect(rights(none)).toEqual([false, false]);
});

it('stores each level as one role and reads it back', () => {
  for (const level of ACCESS_LEVELS) expect(levelOf(ROLE_OF_LEVEL[level])).toBe(level);
});

it('tells somebody who is not in the workspace from a person who only reads', () => {
  expect(rightsOf(null)).toBeNull();
  expect(rightsOf('viewer')).toEqual({ chat: false, approve: false });
  expect(rightsOf('member')).toEqual({ chat: true, approve: false });
  expect(rightsOf('approver')).toEqual({ chat: true, approve: true });
});
