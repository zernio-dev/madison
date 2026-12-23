// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ cloud: true, unfinished: vi.fn(), staff: vi.fn() }));
vi.mock('@/libs/auth', () => ({ unfinishedDeleteOfRequest: h.unfinished, requireStaff: h.staff }));
vi.mock('@/libs/auth/config', () => ({ isCloudAuth: () => h.cloud }));
vi.mock('@/components/shell/SignInFrame', () => ({
  SignInFrame: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock('./FinishDelete', () => ({
  FinishDelete: ({ workspaceId, name }: { workspaceId: string; name: string }) => <p>{`finish ${workspaceId} ${name}`}</p>,
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('404');
  },
}));

import WorkspaceDeletedPage from '../workspace-deleted/page';
import DeleteWorkspacePage from './page';

beforeEach(() => {
  h.cloud = true;
  h.unfinished.mockReset().mockResolvedValue(null);
  h.staff.mockReset().mockResolvedValue({ workspaceId: 'w1' });
});
afterEach(cleanup);

describe('/delete-workspace', () => {
  it('gives the owner of an unfinished delete the button that finishes it', async () => {
    h.unfinished.mockResolvedValue({ workspaceId: 'w1', name: 'Example Shop' });
    render(await DeleteWorkspacePage());
    expect(screen.getByText('finish w1 Example Shop')).toBeTruthy();
  });

  it('tells a person whose workspace is open that nothing was deleted, and leads back', async () => {
    render(await DeleteWorkspacePage());
    expect(screen.getByRole('heading', { name: 'Your workspace is not deleted' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to Settings' }).getAttribute('href')).toBe('/settings');
  });

  it('leaves everyone else to the gate of the app, and is no page of another install', async () => {
    h.staff.mockRejectedValue(new Error('to /?error=signed_out'));
    await expect(DeleteWorkspacePage()).rejects.toThrow('to /?error=signed_out');
    h.cloud = false;
    await expect(DeleteWorkspacePage()).rejects.toThrow('404');
    expect(h.unfinished).toHaveBeenCalledTimes(1);
  });
});

describe('/workspace-deleted', () => {
  const page = (asked: string | null) => WorkspaceDeletedPage({ searchParams: Promise.resolve(asked === null ? {} : { new: asked }) });

  it('says that a new login makes a new workspace', async () => {
    render(await page(null));
    expect(screen.getByText(/you get a new, empty workspace/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to login' }).getAttribute('href')).toBe('/');
  });

  it.each([
    ['tomorrow', /If you log in again tomorrow or later, you get a new, empty workspace/],
    ['next-month', /from next month/],
    ['suspended', /you get no new free one/],
    ['__proto__', /If you log in again, you get a new, empty workspace/],
  ])('says when a new one may come: %s', async (when, words) => {
    render(await page(when));
    expect(screen.getByText(words)).toBeTruthy();
  });

  it('says it when Zernio did not confirm the end of the access, and only then', async () => {
    render(await page(null));
    expect(screen.queryByText(/did not confirm/)).toBeNull();
    render(await WorkspaceDeletedPage({ searchParams: Promise.resolve({ zernio: 'check' }) }));
    expect(screen.getByText(/did not confirm that Madison’s access ended/)).toBeTruthy();
  });

  it('promises no new one after a suspension', async () => {
    render(await page('suspended'));
    expect(screen.queryByText(/you get a new, empty workspace/)).toBeNull();
  });

  it('is no page of another install', async () => {
    h.cloud = false;
    await expect(page(null)).rejects.toThrow('404');
  });
});
