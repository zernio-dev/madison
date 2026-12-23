// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

import { ThemeMenuRow } from '../ThemeMenuRow';

// The theme row of the account menu: the word Theme, then Light, Dark and System as icon radio items; a pick keeps the menu open.

const h = vi.hoisted(() => ({ theme: 'system', setTheme: vi.fn() }));
vi.mock('next-themes', () => ({ useTheme: () => ({ theme: h.theme, setTheme: h.setTheme }) }));

beforeEach(() => {
  h.theme = 'system';
  h.setTheme.mockReset();
});
afterEach(cleanup);

const openMenu = async () => {
  render(
    <DropdownMenu>
      <DropdownMenuTrigger>Account</DropdownMenuTrigger>
      <DropdownMenuContent>
        <ThemeMenuRow />
        <DropdownMenuItem>Log out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>,
  );
  await userEvent.click(screen.getByRole('button', { name: 'Account' }));
  return screen.getByRole('menu');
};

describe('ThemeMenuRow', () => {
  it('shows three icon radio items named for the screen reader, the kept look checked', async () => {
    const menu = await openMenu();
    const group = within(menu).getByRole('group', { name: 'Theme' });
    const radios = within(group).getAllByRole('menuitemradio');
    expect(radios.map((radio) => radio.getAttribute('aria-label'))).toEqual(['Light', 'Dark', 'System']);
    expect(radios.map((radio) => radio.textContent)).toEqual(['', '', '']);
    expect(within(group).getByRole('menuitemradio', { name: 'System' }).getAttribute('aria-checked')).toBe('true');
    expect(within(group).getByRole('menuitemradio', { name: 'Dark' }).getAttribute('aria-checked')).toBe('false');
  });

  it('a pick sets the look and keeps the menu open', async () => {
    const menu = await openMenu();
    await userEvent.click(within(menu).getByRole('menuitemradio', { name: 'Dark' }));
    expect(h.setTheme).toHaveBeenCalledWith('dark');
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  it('the left and right arrows move along the row, around the ends', async () => {
    const menu = await openMenu();
    const light = within(menu).getByRole('menuitemradio', { name: 'Light' });
    light.focus();
    fireEvent.keyDown(light, { key: 'ArrowLeft' });
    expect(document.activeElement?.getAttribute('aria-label')).toBe('System');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Light');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Dark');
  });
});
