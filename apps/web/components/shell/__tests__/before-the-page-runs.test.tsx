// @vitest-environment node
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { FinishDelete } from '@/app/delete-workspace/FinishDelete';
import { SidebarProvider } from '@/components/ui/sidebar';

import { LocalSignIn } from '../LocalSignIn';
import { LocalSignInForm } from '../LocalSignInForm';
import { UserMenu } from '../UserMenu';

vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/' }));

/** The buttons of the page that the server draws: its code does not run yet, so a click would be lost. */
const buttonsOf = (page: ReactNode) =>
  (renderToString(page).match(/<button[^>]*>/g) ?? []).filter((button) => !/aria-label="(Show|Hide) key"/.test(button));

describe('a page that the server drew, before its own code runs', () => {
  it.each([
    ['the login of a self-hosted Madison', <LocalSignIn key="login" login />, 2],
    ['the form of the key', <LocalSignInForm key="key" />, 1],
    ['the end of a delete', <FinishDelete key="delete" workspaceId="w" name="Example" />, 1],
    [
      'the account menu',
      <SidebarProvider key="menu">
        <UserMenu
          user={{ name: 'Ana', email: 'ana@example.org' }}
          settings
          settingsBadge={null}
          yourData={false}
          support={false}
          signingOut={false}
          onSignOut={() => {}}
        />
      </SidebarProvider>,
      1,
    ],
  ])('%s takes no click yet', (_name, page, count) => {
    const buttons = buttonsOf(page);
    expect(buttons).toHaveLength(count);
    for (const button of buttons) {
      expect(button).toMatch(/ disabled=""/);
      expect(button).toContain('aria-busy="true"');
    }
  });
});
