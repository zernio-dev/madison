// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { BrainImportPreview } from '@madison/core/madison/brain/brain-transfer-types';
import { BrainTransfer, importedText } from './BrainTransfer';
import { zipFolder } from './folder-zip';

const h = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: h.success, error: h.error } }));

const fetchMock = vi.fn<typeof fetch>();
const TOKEN = 'a'.repeat(64);
const COMMIT = `abcdef1${'2'.repeat(33)}`;

const PREVIEW: BrainImportPreview = {
  files: 4,
  added: ['knowledge/new.md'],
  changed: ['CLAUDE.md'],
  unchanged: 2,
  removed: ['knowledge/old.md', 'assets/brand/colors.md'],
  skipped: ['.git/config'],
  workspace: { id: 'dani-bikes', zipId: null, name: "Dani's Bikes", zipName: "Dani's Bikes" },
  mergeConflict: null,
  token: TOKEN,
};

function show(cloud = false) {
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BrainTransfer cloud={cloud} />
    </QueryClientProvider>,
  );
}

const zip = () => new File([new Uint8Array([0x50, 0x4b, 5, 6])], 'dani-bikes-brain.zip', { type: 'application/zip' });

async function chooseZip(preview: BrainImportPreview = PREVIEW, mayReplace = true) {
  fetchMock.mockResolvedValueOnce(Response.json({ preview, mayReplace }));
  await userEvent.upload(screen.getByLabelText('Zip of a brain to import'), zip());
  return within(await screen.findByRole('dialog', { name: 'Import the brain' }));
}

beforeEach(() => {
  vi.resetAllMocks();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('BrainTransfer', () => {
  it('shows Export and Import, and Export says that the history stays here', async () => {
    show();
    const exportButton = screen.getByRole('button', { name: 'Export' });
    await userEvent.hover(exportButton);
    expect((await screen.findAllByText('Exports the files; the history stays here')).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Import' })).toBeTruthy();
  });

  it('asks if the export can start, then lets the browser save it as it comes in', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/brain/export?check=1']);
    const link = click.mock.contexts[0] as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/api/brain/export');
    // No name of its own: the browser takes the one of the route.
    expect(link.getAttribute('download')).toBe('');
    click.mockRestore();
  });

  it("says why an export failed, in the route's words", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: 'the brain has more than 5000 files', code: 'invalid_resource_state' }, { status: 409 }),
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() =>
      expect(h.error).toHaveBeenCalledWith("The brain wasn't exported", { description: 'The brain has more than 5000 files' }),
    );
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });

  it('shows what each choice does before anything changes, then imports with the choice and the token', async () => {
    show();
    const dialog = await chooseZip();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/brain/import?mode=preview');
    expect(init?.method).toBe('POST');
    expect(dialog.getByText(/4 files\. 1 new, 1 changed, 2 the same/)).toBeTruthy();
    // Merge first: nothing removed.
    expect(dialog.getByRole('radio', { name: 'Merge' }).getAttribute('aria-checked')).toBe('true');
    expect(dialog.queryByText('Removed')).toBeNull();
    await userEvent.click(dialog.getByRole('radio', { name: 'Replace (2 removed)' }));
    expect(dialog.getByText(/files that the zip does not have are removed/)).toBeTruthy();
    expect(dialog.getByText('Removed')).toBeTruthy();

    fetchMock.mockResolvedValueOnce(
      Response.json({ result: { commit: COMMIT, added: 1, changed: 1, removed: 2, settingsChanged: false } }),
    );
    await userEvent.click(dialog.getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(h.success).toHaveBeenCalled());
    expect(fetchMock.mock.calls[1]![0]).toBe(`/api/brain/import?mode=replace&token=${TOKEN}`);
    const [title, options] = h.success.mock.calls[0]!;
    expect(title).toBe('Imported: 1 new, 1 changed, 2 removed');
    // No command for a terminal, and no commit in the text: the toast has an Undo button.
    expect(JSON.stringify(options)).not.toMatch(/git|abcdef1/);
    expect(options.action.label).toBe('Undo');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fetchMock.mockResolvedValueOnce(Response.json({ result: { commit: 'f'.repeat(40), settingsChanged: false } }));
    options.action.onClick();
    await waitFor(() => expect(h.success).toHaveBeenCalledTimes(2));
    const [undoUrl, undoInit] = fetchMock.mock.calls[2]!;
    expect(undoUrl).toBe(`/api/brain/import?mode=undo&commit=${COMMIT}`);
    expect(undoInit?.method).toBe('POST');
    expect(undoInit?.body).toBeNull();
    expect(h.success.mock.calls[1]![0]).toBe('Import undone: the brain is as it was before');
  });

  describe('a Merge that also takes the example product away', () => {
    const EXAMPLE = 'knowledge/products/example-product.md';
    const INDEX = 'knowledge/products/INDEX.md';
    const OF_MERGE = 'e'.repeat(64);
    const WITH_EXAMPLE: BrainImportPreview = {
      ...PREVIEW,
      removed: [EXAMPLE, 'knowledge/old.md'],
      example: { removed: [EXAMPLE], changed: [INDEX], token: OF_MERGE },
    };
    const says = /removes the unchanged example product/;
    /** The line at the top of the window. */
    const top = () => screen.getByText('dani-bikes-brain.zip').parentElement?.textContent;
    const listed = (dialog: Awaited<ReturnType<typeof chooseZip>>, title: string) =>
      dialog.queryByText(title)?.closest('details')?.textContent;

    it('says so and names both files before the import, and sends the token that allows it', async () => {
      show();
      const dialog = await chooseZip(WITH_EXAMPLE);
      expect(dialog.getByText(says)).toBeTruthy();
      expect(listed(dialog, 'Removed')).toContain(EXAMPLE);
      expect(listed(dialog, 'Removed')).not.toContain('old.md');
      expect(listed(dialog, 'Changed')).toContain(INDEX);
      fetchMock.mockResolvedValueOnce(
        Response.json({ result: { commit: COMMIT, added: 1, changed: 2, removed: 1, settingsChanged: false } }),
      );
      await userEvent.click(dialog.getByRole('button', { name: 'Import' }));
      await waitFor(() => expect(h.success).toHaveBeenCalled());
      expect(fetchMock.mock.calls[1]![0]).toBe(`/api/brain/import?mode=merge&token=${OF_MERGE}`);
      expect(h.success.mock.calls[0]![0]).toBe('Imported: 1 new, 2 changed, 1 removed');
    });

    it('is not of Replace, which has its own words, its own list and the token of the preview', async () => {
      show();
      const dialog = await chooseZip(WITH_EXAMPLE);
      await userEvent.click(dialog.getByRole('radio', { name: 'Replace (2 removed)' }));
      expect(dialog.queryByText(says)).toBeNull();
      expect(listed(dialog, 'Removed')).toContain('old.md');
      expect(listed(dialog, 'Changed')).not.toContain(INDEX);
      fetchMock.mockResolvedValueOnce(
        Response.json({ result: { commit: COMMIT, added: 1, changed: 1, removed: 2, settingsChanged: false } }),
      );
      await userEvent.click(dialog.getByRole('button', { name: 'Import' }));
      await waitFor(() => expect(h.success).toHaveBeenCalled());
      expect(fetchMock.mock.calls[1]![0]).toBe(`/api/brain/import?mode=replace&token=${TOKEN}`);
    });

    it('counts at the top what the lists name, with each choice', async () => {
      show();
      const dialog = await chooseZip({ ...WITH_EXAMPLE, files: 1, added: ['knowledge/products/city-bike.md'], changed: [], unchanged: 0 });
      expect(top()).toBe('dani-bikes-brain.zip: 1 file in the zip. 1 new, 1 changed, 1 removed.');
      for (const title of ['New', 'Changed', 'Removed']) expect(listed(dialog, title)).toMatch(new RegExp(`^${title} 1`));
      await userEvent.click(dialog.getByRole('radio', { name: 'Replace (2 removed)' }));
      expect(top()).toBe('dani-bikes-brain.zip: 1 file. 1 new.');
      await userEvent.click(dialog.getByRole('radio', { name: 'Merge' }));
      expect(top()).toBe('dani-bikes-brain.zip: 1 file in the zip. 1 new, 1 changed, 1 removed.');
    });

    it('names the row in the index only when the index changes', async () => {
      show();
      const dialog = await chooseZip(WITH_EXAMPLE);
      expect(dialog.getByText(says).textContent).toBe(
        'Adds the new files, updates the changed ones, and removes the unchanged example product and its row in the index. Every other file stays.',
      );
      await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
      const other = await chooseZip({ ...WITH_EXAMPLE, example: { removed: [EXAMPLE], changed: [], token: OF_MERGE } });
      expect(other.getByText(says).textContent).toBe(
        'Adds the new files, updates the changed ones, and removes the unchanged example product. Every other file stays.',
      );
    });

    it('is not said when the example stays, and the top line has its old words', async () => {
      show();
      const dialog = await chooseZip();
      expect(top()).not.toMatch(/in the zip|removed/);
      expect(dialog.queryByText(says)).toBeNull();
      expect(dialog.getByText(/Every other file stays|Nothing is removed/)).toBeTruthy();
    });
  });

  it('asks before the tab closes, only while the import runs', async () => {
    show();
    const dialog = await chooseZip();
    const closes = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    expect(closes()).toBe(false);
    let answer = (_: Response) => {};
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => (answer = resolve)));
    await userEvent.click(dialog.getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(closes()).toBe(true));
    answer(Response.json({ result: { commit: COMMIT, added: 1, changed: 1, removed: 0, settingsChanged: false } }));
    await waitFor(() => expect(h.success).toHaveBeenCalled());
    expect(closes()).toBe(false);
  });

  it("says why an Undo was refused, in the route's words", async () => {
    show();
    const dialog = await chooseZip();
    fetchMock.mockResolvedValueOnce(
      Response.json({ result: { commit: COMMIT, added: 1, changed: 1, removed: 0, settingsChanged: false } }),
    );
    await userEvent.click(dialog.getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(h.success).toHaveBeenCalled());
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: 'the brain changed since the import, so it cannot be undone here' }, { status: 409 }),
    );
    h.success.mock.calls[0]![1].action.onClick();
    await waitFor(() =>
      expect(h.error).toHaveBeenCalledWith('The undo did not finish', {
        description: 'The brain changed since the import, so it cannot be undone here',
      }),
    );
  });

  it('Merge and Replace are two buttons; the arrow keys move the choice', async () => {
    show();
    const dialog = await chooseZip();
    const merge = dialog.getByRole('radio', { name: 'Merge' });
    merge.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(dialog.getByRole('radio', { name: 'Replace (2 removed)' }).getAttribute('aria-checked')).toBe('true');
    expect(merge.getAttribute('aria-checked')).toBe('false');
    expect(document.activeElement).toBe(dialog.getByRole('radio', { name: 'Replace (2 removed)' }));
  });

  it('Replace is off for a member of a cloud workspace, and the dialog says who can use it', async () => {
    show();
    const dialog = await chooseZip(PREVIEW, false);
    expect(dialog.getByRole('radio', { name: 'Replace (2 removed)' })).toHaveProperty('disabled', true);
    expect(dialog.getByText('Only the owner of the workspace can use Replace, because it removes files.')).toBeTruthy();
    const merge = dialog.getByRole('radio', { name: 'Merge' });
    merge.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(merge.getAttribute('aria-checked')).toBe('true');
  });

  it('Cancel closes the dialog with no import', async () => {
    show();
    const dialog = await chooseZip();
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('cannot be closed while the import runs', async () => {
    show();
    const dialog = await chooseZip();
    let answer = (_: Response) => {};
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => (answer = resolve)));
    await userEvent.click(dialog.getByRole('button', { name: 'Import' }));
    expect(await dialog.findByRole('button', { name: 'Importing…' })).toBeTruthy();
    expect(dialog.getByText(/^Saving \d+ files?…$/).textContent).toBe('Saving 2 files…');
    expect(dialog.getAllByRole<HTMLButtonElement>('radio').map(({ disabled }) => disabled)).toEqual([true, true]);
    // Not on a button that is off now: Tab would leave the panel from there.
    expect(document.activeElement?.closest('[data-slot="drawer-body"]')).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    expect((dialog.getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('dialog', { name: 'Import the brain' })).toBeTruthy();
    answer(Response.json({ error: 'busy' }, { status: 409 }));
    await waitFor(() => expect(h.error).toHaveBeenCalled());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says that the id of another company is not taken, and why Merge cannot take a zip', async () => {
    show();
    const dialog = await chooseZip({
      ...PREVIEW,
      workspace: { id: 'dani-bikes', zipId: 'other-co', name: "Dani's Bikes", zipName: 'Other Co' },
      mergeConflict: 'CLAUDE.md is a file here and a folder in the zip: only Replace can take this zip',
    });
    expect(dialog.getByText(/The id here stays/).textContent).toContain('other-co');
    expect(dialog.getByText(/The company name becomes Other Co/)).toBeTruthy();
    expect((dialog.getByRole('radio', { name: 'Merge' }) as HTMLButtonElement).disabled).toBe(true);
    // Replace removes files: the person chooses it, the dialog never does.
    expect(dialog.getByRole('radio', { name: /Replace/ }).getAttribute('aria-checked')).toBe('false');
    expect((dialog.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(dialog.getByRole('radio', { name: /Replace/ }));
    expect((dialog.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows a refused zip as a toast, and opens no dialog', async () => {
    show();
    fetchMock.mockResolvedValueOnce(Response.json({ error: 'the path "../evil.md" has an empty part, "." or ".."' }, { status: 400 }));
    await userEvent.upload(screen.getByLabelText('Zip of a brain to import'), zip());
    await waitFor(() =>
      expect(h.error).toHaveBeenCalledWith("This zip can't be imported", {
        description: 'The path "../evil.md" has an empty part, "." or ".."',
      }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    [true, 'Hidden files and settings stay.', 'Left out (hidden files and settings)'],
    [false, 'madison.yaml, hidden files and the git history stay.', 'Left out (hidden, or ignored by git here)'],
  ])('says what stays with Replace, and what is left out (cloud: %s)', async (cloud, stays, leftOut) => {
    show(cloud);
    const dialog = await chooseZip();
    expect(dialog.getByText(leftOut, { exact: false })).toBeTruthy();
    await userEvent.click(dialog.getByRole('radio', { name: /^Replace/ }));
    expect(dialog.getByText(stays, { exact: false })).toBeTruthy();
    expect(/git|madison\.yaml/.test(dialog.getByText(/^The brain becomes the zip/).textContent!)).toBe(!cloud);
  });

  describe('a zip too big for one request, in the cloud', () => {
    const files = Array.from({ length: 1001 }, (_, i) => ({ path: `knowledge/n${i}.md`, data: new TextEncoder().encode(`note ${i}`) }));
    const versions = { 'knowledge/n0.md': 'e1' };
    const check = {
      added: files.slice(1).map(({ path }) => path),
      changed: ['knowledge/n0.md'],
      unchanged: 0,
      skipped: [],
      versions,
      started: false,
    };
    const calls = () => fetchMock.mock.calls.map(([url]) => new URLSearchParams(String(url).split('?')[1]));
    const chooseBig = async () => {
      const name = 'big.zip';
      await userEvent.upload(screen.getByLabelText('Zip of a brain to import'), new File([await zipFolder(files).arrayBuffer()], name));
      return within(await screen.findByRole('dialog', { name: 'Import the brain' }));
    };

    it('shows the files that it replaces, then sends it in parts, and goes on after one fails', async () => {
      show(true);
      fetchMock.mockResolvedValueOnce(Response.json({ check }));
      const dialog = await chooseBig();
      expect(calls().map((query) => query.get('mode'))).toEqual(['check']);
      expect(dialog.getByText(/1 file in the brain will be replaced by the zip's\. You can't undo an import of this size\./)).toBeTruthy();
      expect(dialog.getByText('knowledge/n0.md')).toBeTruthy();
      expect(dialog.queryByRole('radio')).toBeNull();
      expect(dialog.getByRole('button', { name: 'Export the brain first' })).toBeTruthy();
      expect(dialog.getByText(/1001 files\. 1000 new, 1 changed\./)).toBeTruthy();

      const result = { commit: COMMIT, added: 499, changed: 1, removed: 0, settingsChanged: false };
      const left = { added: ['knowledge/n1000.md'], changed: [], unchanged: 1000, skipped: [], versions: {}, started: true };
      fetchMock
        .mockResolvedValueOnce(Response.json({ result }))
        .mockResolvedValueOnce(Response.json({ error: 'the store is away' }, { status: 503 }))
        .mockResolvedValueOnce(Response.json({ check: left }));
      await userEvent.click(dialog.getByRole('button', { name: 'Import' }));
      expect(await dialog.findByText('The import stopped: The store is away')).toBeTruthy();
      expect(calls().map((query) => [query.get('mode'), query.get('done'), query.get('total')])).toEqual([
        ['check', null, null],
        ['part', '500', '1001'],
        ['part', '1000', '1001'],
        ['check', null, null],
      ]);

      fetchMock.mockResolvedValueOnce(Response.json({ result: { ...result, added: 1, changed: 0 } }));
      await userEvent.click(dialog.getByRole('button', { name: 'Go on' }));
      await waitFor(() => expect(h.success).toHaveBeenCalledWith('Imported: 1 new, 0 changed, 0 removed'));
      expect(calls().at(-1)?.get('done')).toBe('1001');
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('says why the check refused a zip that no request takes, and offers Replace when one does', async () => {
      const noRoom = () => Response.json({ error: 'the brain has no room for this zip' }, { status: 413 });
      show(true);
      fetchMock.mockResolvedValueOnce(noRoom()).mockResolvedValueOnce(Response.json({ error: 'too many files' }, { status: 413 }));
      const big = () => new File([bytes], 'big.zip');
      const bytes = await zipFolder(files).arrayBuffer();
      await userEvent.upload(screen.getByLabelText('Zip of a brain to import'), big());
      await waitFor(() =>
        expect(h.error).toHaveBeenCalledWith("This zip can't be imported", { description: 'The brain has no room for this zip' }),
      );
      fetchMock.mockResolvedValueOnce(noRoom()).mockResolvedValueOnce(Response.json({ preview: PREVIEW, mayReplace: true }));
      expect((await chooseBig()).getByRole('radio', { name: /Replace/ })).toBeTruthy();
    });

    it('a small zip with few changes goes in one request, with Replace and Undo', async () => {
      show(true);
      fetchMock
        .mockResolvedValueOnce(Response.json({ check: { ...check, added: ['knowledge/n1.md'], unchanged: 999 } }))
        .mockResolvedValueOnce(Response.json({ preview: PREVIEW, mayReplace: true }));
      const dialog = await chooseBig();
      expect(calls().map((query) => query.get('mode'))).toEqual(['check', 'preview']);
      expect(dialog.getByRole('radio', { name: /Replace/ })).toBeTruthy();
    });

    it('warns before the tab closes, stops when the person leaves the page, and ends an import with nothing left', async () => {
      show(true);
      fetchMock.mockResolvedValueOnce(Response.json({ check }));
      const dialog = await chooseBig();
      const closes = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
      expect(closes()).toBe(false);
      let answer = (_: Response) => {};
      fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => (answer = resolve)));
      await userEvent.click(dialog.getByRole('button', { name: 'Import' }));
      await waitFor(() => expect(calls()).toHaveLength(2));
      expect(closes()).toBe(true);
      expect((dialog.getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(true);
      expect(document.activeElement?.closest('[data-slot="drawer-body"]')).toBeTruthy();
      cleanup();
      expect(closes()).toBe(false);
      answer(Response.json({ result: { commit: COMMIT, added: 499, changed: 1, removed: 0, settingsChanged: false } }));
      await waitFor(() => expect(h.error).toHaveBeenCalledWith('The import stopped', expect.anything()));
      expect(calls()).toHaveLength(2);

      // The same zip again: everything is in, so only the notice of the import is left.
      fetchMock.mockReset();
      show(true);
      fetchMock
        .mockResolvedValueOnce(Response.json({ check: { ...check, added: [], changed: [], unchanged: 1001, started: true } }))
        .mockResolvedValueOnce(Response.json({ ok: true }));
      const again = await chooseBig();
      expect(again.getByText(/Nothing changes/)).toBeTruthy();
      expect(calls().map((query) => query.get('mode'))).toEqual(['check', 'end']);
    });

    it('a self-hosted Madison gets the zip in one request, as before', async () => {
      show();
      fetchMock.mockResolvedValueOnce(Response.json({ preview: PREVIEW, mayReplace: true }));
      await chooseBig();
      expect(calls().map((query) => query.get('mode'))).toEqual(['preview']);
    });
  });

  it('an import that changes nothing says so', () => {
    expect(importedText({ commit: null, added: 0, changed: 0, removed: 0, settingsChanged: false }).title).toMatch(/Nothing to import/);
    expect(importedText({ commit: COMMIT, added: 0, changed: 1, removed: 0, settingsChanged: true }).description).toMatch(
      /restart Madison/,
    );
    expect(importedText({ commit: COMMIT, added: 0, changed: 1, removed: 0, settingsChanged: false }).description).toBeUndefined();
  });
});
