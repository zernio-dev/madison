// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { WorkspaceExit } from '@/libs/workspace-exit';

import { leaveWhenSignedOut, markEnding } from '@/libs/auth/signed-out';

import { FinishDelete } from '../../delete-workspace/FinishDelete';
import { WorkspaceExitPanel } from './WorkspaceExitPanel';

const h = vi.hoisted(() => ({ signOut: vi.fn(), order: [] as string[] }));
vi.mock('@/libs/auth/client', () => ({ authClient: { signOut: h.signOut } }));
vi.mock('@/libs/support-chat/crisp', () => ({ forgetSupportChat: () => h.order.push('forget chat') }));

const EXIT: WorkspaceExit = { workspaceId: 'w1', name: 'Acme Shoes', canDelete: true, suspended: false };
const calls: { url: string; method: string; body: unknown }[] = [];
/** The answer of the next call of each route. */
let answers: Record<string, () => Response | Promise<Response>>;
const assign = vi.fn();

beforeEach(() => {
  calls.length = 0;
  h.order.length = 0;
  markEnding(false);
  h.signOut.mockReset().mockImplementation(async () => void h.order.push('log out'));
  assign.mockReset();
  answers = {};
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return answers[url]!();
    }),
  );
  vi.stubGlobal('location', { href: 'https://madison.example/settings', assign });
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:zip'), revokeObjectURL: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const show = (exit: WorkspaceExit = EXIT) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WorkspaceExitPanel exit={exit} />
    </QueryClientProvider>,
  );
const refusal = (status: number, error: string) => () => Response.json({ error }, { status });
async function openDialog() {
  await userEvent.click(screen.getByRole('button', { name: 'Delete workspace' }));
  return within(await screen.findByRole('dialog'));
}
async function typeName(dialog: Awaited<ReturnType<typeof openDialog>>, name = EXIT.name) {
  await userEvent.type(dialog.getByRole('textbox'), name);
  return dialog.getByRole('button', { name: 'Delete workspace' }) as HTMLButtonElement;
}

describe('Export', () => {
  it('shows the wait, and then saves the zip under the name that the route gives', async () => {
    let done!: (response: Response) => void;
    answers['/api/workspace/export'] = () => new Promise((resolve) => (done = resolve));
    show();
    expect(
      screen.getByText(
        'Chats, reports, checks, rule data, settings, members and the brain in one zip, without your keys and the images in chats',
      ),
    ).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement;
    await userEvent.click(button);
    expect((await screen.findByRole('status')).textContent).toContain('Keep this page open');
    expect(button.disabled).toBe(true);
    done(new Response('zip', { headers: { 'content-disposition': 'attachment; filename="acme-export.zip"' } }));
    expect(await screen.findByText('The zip is in your downloads.')).toBeTruthy();
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
  });

  it('says why it failed, in the words of the route, and can run again', async () => {
    answers['/api/workspace/export'] = refusal(503, 'The files of this workspace cannot be reached now. Try again later');
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect((await screen.findByRole('alert')).textContent).toContain('cannot be reached now');
    expect((screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('Delete workspace', () => {
  it('goes to its own page also when another request of the page is refused, as logged out, before the answer comes', async () => {
    let done!: (response: Response) => void;
    answers['/api/workspace/delete'] = () => new Promise((resolve) => (done = resolve));
    const signedOut = () => leaveWhenSignedOut(new Response(null, { status: 401 }));
    show();
    await userEvent.click(await typeName(await openDialog()));
    // The server ended the session already.
    signedOut();
    expect(assign).not.toHaveBeenCalled();
    h.signOut.mockImplementation(async () => signedOut());
    done(Response.json({ loginEnded: false }));
    await waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('/workspace-deleted?zernio=check'));
  });

  it('lets a later 401 open the login page when the delete did not start', async () => {
    answers['/api/workspace/delete'] = refusal(409, 'A person must look first.');
    show();
    await userEvent.click(await typeName(await openDialog()));
    await screen.findByText(/A person must look first/);
    leaveWhenSignedOut(new Response(null, { status: 401 }));
    expect(assign).toHaveBeenCalledExactlyOnceWith('/?error=signed_out');
  });

  it('is not there for a workspace that came from an older install', () => {
    show({ ...EXIT, canDelete: false });
    expect(screen.getByRole('button', { name: 'Export' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete workspace' })).toBeNull();
  });

  it('says what goes, what stays and that there is no undo, and offers the export first', async () => {
    answers['/api/workspace/export'] = () => new Response('zip');
    show();
    const dialog = await openDialog();
    expect(dialog.getByText('What goes for good')).toBeTruthy();
    expect(dialog.getByText('What stays')).toBeTruthy();
    expect(dialog.getByText(/There is no undo/)).toBeTruthy();
    expect(dialog.queryByText(/suspended/)).toBeNull();
    await userEvent.click(dialog.getByRole('button', { name: 'Export first' }));
    expect(await dialog.findByText('The zip is in your downloads.')).toBeTruthy();
    expect(calls.map((call) => call.url)).toEqual(['/api/workspace/export']);
  });

  it('promises no new workspace when staff suspended this one', async () => {
    show({ ...EXIT, suspended: true });
    const dialog = await openDialog();
    expect(dialog.getByText(/gets no new free workspace/)).toBeTruthy();
  });

  it('keeps the red button off until the name matches, and also stops the Enter key', async () => {
    show();
    const dialog = await openDialog();
    const button = await typeName(dialog, 'acme shoes');
    expect(button.disabled).toBe(true);
    await userEvent.type(dialog.getByRole('textbox'), '{Enter}');
    expect(calls).toEqual([]);
    await userEvent.clear(dialog.getByRole('textbox'));
    expect((await typeName(dialog, '  Acme  Shoes ')).disabled).toBe(false);
    // Closed and opened again: the name is asked again.
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(((await openDialog()).getByRole('textbox') as HTMLInputElement).value).toBe('');
  });

  it('sends the id, clears this browser after the logout, and opens the page that says it', async () => {
    window.localStorage.setItem('madison.chat.folders', '{"folders":[{"name":"Secret plan"}]}');
    window.localStorage.setItem('theme', 'dark');
    let done!: (response: Response) => void;
    answers['/api/workspace/delete'] = () => new Promise((resolve) => (done = resolve));
    show();
    const dialog = await openDialog();
    await userEvent.click(await typeName(dialog));
    expect(dialog.getByRole('status').textContent).toContain('Keep this page open');
    // It cannot be closed while it runs.
    expect((dialog.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeTruthy();
    done(Response.json({ deleted: 'w1', removed: {}, newWorkspace: 'now' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/workspace-deleted'));
    expect(calls).toEqual([{ url: '/api/workspace/delete', method: 'POST', body: { confirm: 'w1' } }]);
    expect(h.order).toEqual(['log out', 'forget chat']);
    expect(window.localStorage.getItem('madison.chat.folders')).toBeNull();
    expect(window.localStorage.getItem('theme')).toBe('dark');
  });

  it('shows a refusal in the dialog, and opens the page of an unfinished delete for any other failure', async () => {
    answers['/api/workspace/delete'] = refusal(403, 'Only the owner of the workspace can do this');
    show();
    const dialog = await openDialog();
    await userEvent.click(await typeName(dialog));
    expect((await dialog.findByRole('alert')).textContent).toContain('Only the owner');
    expect(assign).not.toHaveBeenCalled();
    const proxy = () => new Response('<h1>503</h1>', { status: 503, headers: { 'content-type': 'text/html' } });
    for (const failure of [refusal(500, 'Something went wrong'), proxy, () => Promise.reject(new TypeError('network'))]) {
      assign.mockReset();
      answers['/api/workspace/delete'] = failure;
      cleanup();
      show();
      const again = await openDialog();
      await userEvent.click(await typeName(again));
      await waitFor(() => expect(assign).toHaveBeenCalledWith('/delete-workspace'));
    }
    expect(h.signOut).not.toHaveBeenCalled();
  });
});

describe('the page of an unfinished delete', () => {
  it('says the state in words, runs the delete again, and stays when it stops again', async () => {
    answers['/api/workspace/delete'] = refusal(500, 'Something went wrong');
    render(<FinishDelete workspaceId="w1" name="Acme Shoes" />);
    expect(screen.getByRole('heading', { name: 'The delete is not finished' })).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Finish the delete' }) as HTMLButtonElement;
    await userEvent.click(button);
    expect((await screen.findByRole('alert')).textContent).toContain('stopped again');
    expect(assign).not.toHaveBeenCalled();
    answers['/api/workspace/delete'] = () => Response.json({ deleted: 'w1', removed: {}, loginEnded: false, newWorkspace: 'tomorrow' });
    await userEvent.click(button);
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/workspace-deleted?new=tomorrow&zernio=check'));
    expect(calls.at(-1)).toEqual({ url: '/api/workspace/delete', method: 'POST', body: { confirm: 'w1' } });
  });
});
