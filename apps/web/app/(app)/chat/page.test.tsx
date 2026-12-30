import { isValidElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@/libs/auth', () => ({
  withStaffWorkspace: async (run: (staff: unknown) => unknown) => run({ userId: 'user-1', email: 'staff@example.com' }),
}));
vi.mock('@/libs/setup/build-chat', () => ({ isChatOfSetup: vi.fn() }));
vi.mock('@/libs/setup/setup-gate', () => ({ waitsForSetup: async () => false }));
vi.mock('./ChatReportDemo', () => ({ ChatReportDemo: () => null }));
vi.mock('./ChatView', () => ({ ChatView: () => null }));

import ChatPage from './page';

afterEach(() => vi.unstubAllEnvs());

it.each([
  ['local', 'true', true],
  ['local', '', false],
  ['cloud', 'true', false],
])('has the own MCP servers in the message box only on a self-hosted install with the setting: %s, %s', async (auth, setting, shown) => {
  vi.stubEnv('MADISON_AUTH', auth);
  vi.stubEnv('MADISON_CUSTOM_MCP', setting);
  const page = await ChatPage({ searchParams: Promise.resolve({}) });
  expect(isValidElement<{ ownMcp: boolean }>(page) && page.props.ownMcp).toBe(shown);
});
