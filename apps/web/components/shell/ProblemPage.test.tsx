// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const chat = vi.hoisted(() => ({ open: null as null | ((details?: { errorId?: string }) => void) }));
vi.mock('@/components/shell/SupportChat', () => ({ useSupportChat: () => chat.open }));

import { PAGE_BROKE } from '@/libs/missing-file';

import { BrokenPage, MissingPage } from './ProblemPage';

afterEach(() => {
  cleanup();
  chat.open = null;
});

it('says that a page of the server broke, with its id and never its text, and gives the id to support', () => {
  const open = vi.fn();
  chat.open = open;
  render(<BrokenPage error={Object.assign(new Error('relation "x" does not exist'), { digest: '2839471234' })} />);
  const said = screen.getByRole('alert').textContent;
  expect(said).toContain('Something went wrong. Try again in a minute. (Error ID: 2839471234)');
  expect(said).not.toContain('relation');
  screen.getByRole('button', { name: 'Reload' });
  fireEvent.click(screen.getByRole('button', { name: 'Contact support' }));
  expect(open).toHaveBeenCalledWith({ errorId: '2839471234' });
});

it('gives no id for an error of the browser, and links to the support page where there is no chat', () => {
  const error: Error & { digest?: string } = new Error('x is undefined');
  render(<BrokenPage error={error} />);
  const said = screen.getByRole('alert').textContent;
  expect(said).toContain('This page stopped working');
  expect(said).not.toMatch(/Error ID|undefined/);
  expect(screen.getByRole('link', { name: 'Contact support' }).getAttribute('href')).toBe('https://zernio.com/support');
});

it('tells the script in the head which error took the place of the page', () => {
  const told = vi.fn();
  const listen = (event: Event) => told((event as CustomEvent).detail);
  window.addEventListener(PAGE_BROKE, listen);
  render(<BrokenPage error={new Error('Importing a module script failed.')} />);
  window.removeEventListener(PAGE_BROKE, listen);
  expect(told).toHaveBeenCalledExactlyOnceWith('Importing a module script failed.');
});

it('gives a way back from an address with nothing at it', () => {
  render(<MissingPage />);
  expect(screen.getByRole('link', { name: 'Open Madison' }).getAttribute('href')).toBe('/');
});
