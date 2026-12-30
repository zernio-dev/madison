'use client';

import { useAccess } from '../access';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { DismissLock } from '@/components/ui/dismiss-lock';
import { DrawerBody, DrawerFooter, DrawerShell } from '@/components/ui/drawer-shell';
import { Check, Download, Upload } from '@/components/ui/icons';
import { toast } from '@/components/ui/sonner';
import { Tooltip } from '@/components/ui/tooltip';
import { WaitStatus } from '@/components/ui/wait-status';
import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { LONG_LIMIT_MS, timedFetch } from '@/libs/timed-fetch';
import { cn } from '@/libs/design-system';
import { failureOf } from '@/libs/download';
import {
  MAX_BRAIN_ZIP_BYTES,
  type BrainImportMode,
  type BrainImportPreview,
  type ImportResult,
  type UndoResult,
} from '@madison/core/madison/brain/brain-transfer-types';
import {
  type BigZipFile,
  fitsOneRequest,
  type ImportCheck,
  type ImportFile,
  importId,
  listOf,
  MAX_CHANGE_FILES,
  openBigZip,
  PART_LIMITS,
  partsOf,
  partZip,
  seenHash,
} from '@madison/core/madison/brain/store/import-parts';
import { isLeftOut } from '@madison/core/madison/brain/store/brain-paths';
import { MADISON_QUERY_KEY } from '../paged-list';

/** The tooltip of Export: what the zip has, and what it has not. */
const EXPORT_HINT = 'Exports the files; the history stays here';

/**
 * The zip of the brain, saved by the browser as it comes in, under the name that the route gives: it can be 500 MB, too much to
 * hold in the page. A browser cannot show why such a download is refused, so the page asks first.
 */
async function downloadBrain(): Promise<void> {
  const response = await timedFetch('/api/brain/export?check=1', { cache: 'no-store' });
  leaveWhenSignedOut(response);
  if (!response.ok) throw await failureOf(response, false);
  const link = document.createElement('a');
  link.href = '/api/brain/export';
  link.download = '';
  document.body.append(link);
  link.click();
  link.remove();
}

/** One call of the import route: with the zip or JSON as the body, or with none (the undo). */
async function postZip<T>(file: Blob | string | null, query: Record<string, string>): Promise<T> {
  const response = await timedFetch(`/api/brain/import?${new URLSearchParams(query)}`, {
    method: 'POST',
    headers: file ? { 'Content-Type': typeof file === 'string' ? 'application/json' : 'application/zip' } : undefined,
    body: file,
    cache: 'no-store',
    limitMs: LONG_LIMIT_MS,
  });
  leaveWhenSignedOut(response);
  if (!response.ok) throw await failureOf(response, query.mode !== 'preview' && query.mode !== 'check');
  return response.json() as Promise<T>;
}

/** `mayReplace`: this person may import with Replace, which removes files. */
type Preview = { preview: BrainImportPreview; mayReplace: boolean };
const previewImport = (file: Blob) => postZip<Preview>(file, { mode: 'preview' });
const runImport = async (file: Blob, mode: BrainImportMode, token: string) =>
  (await postZip<{ result: ImportResult }>(file, { mode, token })).result;
const undoImport = async (commit: string) => (await postZip<{ result: UndoResult }>(null, { mode: 'undo', commit })).result;

/** A zip that is too big for one request: it goes in parts (store/import-parts.ts). `check`: what the person looks at. */
type BigImport = { file: Blob; name: string; files: BigZipFile[]; list: ImportFile[]; id: string; check: ImportCheck };

const checkImport = async (list: ImportFile[]) =>
  (await postZip<{ check: ImportCheck }>(JSON.stringify({ files: list }), { mode: 'check' })).check;
/** The imports that stopped in this tab: the store takes one for running until some minutes after its last part. */
export const stoppedHere = new Set<string>();
/** An import in parts is over, though not all of its files came. */
export const endImport = (id: string) => postZip<{ ok: true }>(null, { mode: 'end', id });

/** The look at a zip that goes in parts: too big for one request, or with more changes than one takes. Null for every other zip. */
async function lookAtBig(
  file: Blob,
  name: string,
  onReading: (text: string) => void,
  /** Why the check refused the list: the words for the person when the one request is refused too. */
  onRefused: (reason: unknown) => void,
): Promise<BigImport | null> {
  let small = file.size <= PART_LIMITS.zipBytes;
  try {
    const all = await openBigZip(file);
    small = fitsOneRequest(file, all);
    if (small && all.length <= MAX_CHANGE_FILES) return null;
    const files = all.filter(({ brainPath }) => !isLeftOut(brainPath));
    if (files.length === 0) throw new Error('The zip has no file of a brain.');
    const list = await listOf(file, files, (done) => onReading(`Reading ${Math.floor((done / files.length) * 100)}%…`));
    const check = await checkImport(list).catch((reason: unknown) => {
      onRefused(reason);
      throw reason;
    });
    if (small && !check.started && check.added.length + check.changed.length <= MAX_CHANGE_FILES) return null;
    const skipped = all.filter(({ brainPath }) => isLeftOut(brainPath)).map(({ path }) => path);
    return { file, name, files, list, id: await importId(list), check: { ...check, skipped } };
  } catch (error) {
    // The server says what is wrong with a small zip, and can offer Replace for it.
    if (small) return null;
    throw error;
  }
}
const nothingLeft = ({ added, changed }: ImportCheck) => added.length === 0 && changed.length === 0;

/** The person left the page while an import in parts ran. */
class LeftError extends Error {}

/** The new and the changed files, part after part. `onPart` hears of each before it goes. */
async function sendParts({ file, files, id, check }: BigImport, onPart: (part: number, of: number) => void): Promise<ImportResult> {
  const wanted = new Set([...check.added, ...check.changed]);
  const parts = partsOf(files.filter(({ brainPath }) => wanted.has(brainPath)));
  const total: ImportResult = { commit: null, added: 0, changed: 0, removed: 0, settingsChanged: false };
  let done = check.unchanged;
  for (const [index, part] of parts.entries()) {
    onPart(index + 1, parts.length);
    done += part.length;
    const { result } = await postZip<{ result: ImportResult }>(await partZip(file, part), {
      mode: 'part',
      id,
      done: String(done),
      total: String(files.length),
      seen: await seenHash(
        part.map(({ brainPath }) => brainPath),
        check.versions,
      ),
    });
    total.commit = result.commit ?? total.commit;
    total.added += result.added;
    total.changed += result.changed;
  }
  return total;
}

const RESTART = 'The settings changed: restart Madison to use them.';

/** The toast after an import: what changed. Its Undo button takes the import back. */
export function importedText(result: ImportResult): { title: string; description?: string } {
  if (!result.commit) return { title: 'Nothing to import: the brain already has these files' };
  const parts = [`${result.added} new`, `${result.changed} changed`, `${result.removed} removed`];
  return { title: `Imported: ${parts.join(', ')}`, description: result.settingsChanged ? RESTART : undefined };
}

/** The two ways to import, as one control of two bordered buttons: the chosen one is filled. Arrow keys move the choice. */
function ModeToggle({
  value,
  onChange,
  removed,
  mayReplace,
  mergeConflict,
  busy,
}: {
  value: BrainImportMode | null;
  onChange: (mode: BrainImportMode) => void;
  removed: number;
  mayReplace: boolean;
  mergeConflict: string | null;
  busy: boolean;
}) {
  const options: Array<{ mode: BrainImportMode; label: string; disabled: boolean }> = [
    { mode: 'merge', label: 'Merge', disabled: busy || Boolean(mergeConflict) },
    { mode: 'replace', label: `Replace (${removed} removed)`, disabled: busy || !mayReplace },
  ];
  // As a radio group does it: an arrow key chooses the other button and moves the focus to it.
  const move = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const other = options.find((option) => option.mode !== value && !option.disabled);
    if (!other) return;
    onChange(other.mode);
    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-mode="${other.mode}"]`)?.focus();
  };
  return (
    <div role="radiogroup" aria-label="How to import" className="grid grid-cols-2 gap-2">
      {options.map(({ mode, label, disabled }) => {
        const chosen = mode === value;
        return (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={chosen}
            tabIndex={chosen || value === null ? 0 : -1}
            disabled={disabled}
            title={mode === 'merge' && mergeConflict ? mergeConflict : undefined}
            onClick={() => onChange(mode)}
            data-mode={mode}
            onKeyDown={move}
            className={cn(
              'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors',
              'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background',
              chosen ? 'border-foreground bg-foreground text-background' : 'border-input bg-card text-foreground hover:bg-muted',
              'disabled:cursor-not-allowed disabled:opacity-50',
            )}
          >
            {chosen ? <Check aria-hidden className="size-4" /> : null}
            {label}
          </button>
        );
      })}
    </div>
  );
}
const MODE_TEXT: Record<BrainImportMode, string> = {
  merge: 'Adds the new files and updates the changed ones. Every other file stays.',
  replace:
    'The brain becomes the zip: the files that the zip does not have are removed. madison.yaml, hidden files and the git history stay.',
};
/** Merge, when it also takes Madison's example product away. Its row goes only when the index is changed for that. */
const mergeWithoutExampleText = ({ changed }: NonNullable<BrainImportPreview['example']>) =>
  `Adds the new files, updates the changed ones, and removes the unchanged example product${changed.length > 0 ? ' and its row in the index' : ''}. Every other file stays.`;
/** The brain of the cloud is no git folder. */
const CLOUD_REPLACE_TEXT = 'The brain becomes the zip: the files that the zip does not have are removed. Hidden files and settings stay.';
const CLOUD_LEFT_OUT = 'Left out (hidden files and settings)';
/** The most paths of one list in the panel; the count says the rest. */
const SHOWN = 50;

/** `all`: every path, for files that are lost. */
function PathList({ title, paths, all = false }: { title: string; paths: string[]; all?: boolean }) {
  const shown = all ? paths.length : SHOWN;
  if (paths.length === 0) return null;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer select-none hover:text-muted-foreground">
        {title} <span className="tabular-nums text-muted-foreground">{paths.length}</span>
      </summary>
      <ul className="mt-1 max-h-40 overflow-y-auto rounded-sm bg-muted px-2 py-1 font-mono text-xs">
        {paths.slice(0, shown).map((path) => (
          <li key={path} className="truncate" title={path}>
            {path}
          </li>
        ))}
        {paths.length > shown ? <li className="text-muted-foreground">and {paths.length - shown} more</li> : null}
      </ul>
    </details>
  );
}

/**
 * "12 files. 3 new, 9 the same.", without what is 0. `removed`: files of the brain that a Merge takes away. The numbers are then of more
 * than the zip, so the text says which files are in it.
 */
function countsText(
  files: number,
  { added, changed, unchanged }: Pick<ImportCheck, 'added' | 'changed' | 'unchanged'>,
  removed: string[] = [],
): string {
  const counts: Array<[number, string]> = [
    [added.length, 'new'],
    [changed.length, 'changed'],
    [removed.length, 'removed'],
    [unchanged, 'the same'],
  ];
  const parts = counts.filter(([n]) => n > 0).map(([n, what]) => `${n} ${what}`);
  return `${files} ${files === 1 ? 'file' : 'files'}${removed.length > 0 ? ' in the zip' : ''}.${parts.length > 0 ? ` ${parts.join(', ')}.` : ''}`;
}

/** Before a change that has no undo, or only for a while: the way to keep a copy. */
export function ExportFirst() {
  const [exporting, setExporting] = useState(false);
  const exportFirst = async () => {
    setExporting(true);
    try {
      await downloadBrain();
    } catch (error) {
      toast.error("The brain wasn't exported", { description: error instanceof Error ? error.message : undefined });
    } finally {
      setExporting(false);
    }
  };
  return (
    <Button variant="outline" size="sm" className="self-start" onClick={() => void exportFirst()} loading={exporting}>
      {exporting ? null : <Download aria-hidden />} {exporting ? 'Exporting…' : 'Export the brain first'}
    </Button>
  );
}

/** Every button of the panel is off while an import runs: with the focus on one of them, Tab would leave the panel. The text takes it. */
function useKeptFocus() {
  const text = useRef<HTMLDivElement>(null);
  return { text, keepFocus: () => text.current?.focus({ preventScroll: true }) };
}

/** The browser asks before the tab closes while an import runs. */
function useCloseWarning(busy: boolean) {
  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);
}

/** The confirm step: what the import does with each choice, then Cancel or Import. */
function ImportDialog({
  fileName,
  preview,
  mayReplace,
  cloud,
  busy,
  onCancel,
  onImport,
}: Preview & {
  fileName: string;
  cloud: boolean;
  busy: boolean;
  onCancel: () => void;
  onImport: (mode: BrainImportMode) => void;
}) {
  // Replace removes files: it is never chosen for the person, also when Merge cannot take the zip.
  const [mode, setMode] = useState<BrainImportMode | null>(preview.mergeConflict ? null : 'merge');
  const example = mode === 'merge' ? preview.example : undefined;
  const removed = mode === 'replace' ? preview.removed : (example?.removed ?? []);
  const changed = [...preview.changed, ...(example?.changed ?? [])];
  const { text, keepFocus } = useKeptFocus();
  useCloseWarning(busy);
  const writes = preview.added.length + changed.length + removed.length;
  const nothing = mode !== null && writes === 0;
  const { workspace } = preview;
  return (
    <DrawerShell
      open
      onOpenChange={(open) => (open || busy ? undefined : onCancel())}
      size="lg"
      title="Import the brain"
      description={
        <>
          <span className="break-all font-mono">{fileName}</span>: {countsText(preview.files, { ...preview, changed }, example?.removed)}
        </>
      }
    >
      <DismissLock locked={busy} />
      <DrawerBody>
        <div ref={text} tabIndex={-1} className="space-y-(--sheet-gap) outline-none">
          <div className="flex flex-col gap-2">
            <ModeToggle
              value={mode}
              onChange={setMode}
              removed={preview.removed.length}
              mayReplace={mayReplace}
              mergeConflict={preview.mergeConflict}
              busy={busy}
            />
            {mode ? (
              <p className="text-sm text-muted-foreground">
                {example ? mergeWithoutExampleText(example) : cloud && mode === 'replace' ? CLOUD_REPLACE_TEXT : MODE_TEXT[mode]}
              </p>
            ) : null}
            {mayReplace ? null : (
              <p className="text-sm text-muted-foreground">Only the owner of the workspace can use Replace, because it removes files.</p>
            )}
          </div>
          {preview.mergeConflict ? <Callout tone="warning">{preview.mergeConflict}.</Callout> : null}
          {workspace.zipId ? (
            <Callout tone="warning">
              The zip is from another company (id <code>{workspace.zipId}</code>). The id here stays <code>{workspace.id}</code>: every
              stored row carries it.
            </Callout>
          ) : null}
          {workspace.zipName && workspace.zipName !== workspace.name ? (
            <Callout tone="info">
              The company name becomes {workspace.zipName}
              {workspace.name ? ` (now ${workspace.name})` : ''}.
            </Callout>
          ) : null}
          <div className="flex flex-col gap-1.5">
            <PathList title="New" paths={preview.added} />
            <PathList title="Changed" paths={changed} />
            <PathList title="Removed" paths={removed} />
            <PathList title={cloud ? CLOUD_LEFT_OUT : 'Left out (hidden, or ignored by git here)'} paths={preview.skipped} />
          </div>
          {nothing ? <p className="text-sm">Nothing changes: the brain already has these files.</p> : null}
          {busy ? <WaitStatus text={`Saving ${writes} ${writes === 1 ? 'file' : 'files'}…`} /> : null}
        </div>
      </DrawerBody>
      <DrawerFooter>
        <Button variant="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button
          variant={mode === 'replace' && removed.length > 0 ? 'destructive' : 'default'}
          onClick={() => {
            if (!mode) return;
            keepFocus();
            onImport(mode);
          }}
          loading={busy}
          disabled={nothing || !mode}
        >
          {busy ? 'Importing…' : 'Import'}
        </Button>
      </DrawerFooter>
    </DrawerShell>
  );
}

/** The confirm step of a zip that goes in parts, then its progress. It is always a Merge, and has no Undo. */
function BigImportDialog({
  chosen: { name, files, check },
  progress,
  failure,
  onCancel,
  onImport,
}: {
  chosen: BigImport;
  /** The part that is sent now; null when none is. */
  progress: { part: number; of: number } | null;
  /** Why the last try stopped. */
  failure: string | null;
  onCancel: () => void;
  onImport: () => void;
}) {
  const busy = progress !== null;
  const { text, keepFocus } = useKeptFocus();
  const nothing = nothingLeft(check);
  useCloseWarning(busy);
  return (
    <DrawerShell
      open
      onOpenChange={(open) => (open || busy ? undefined : onCancel())}
      size="lg"
      title="Import the brain"
      description={
        <>
          <span className="break-all font-mono">{name}</span>: {countsText(files.length, check)}
        </>
      }
    >
      <DismissLock locked={busy} />
      <DrawerBody>
        <div ref={text} tabIndex={-1} className="space-y-(--sheet-gap) outline-none">
          {failure && !busy ? <Callout tone="danger">The import stopped: {failure}</Callout> : null}
          {busy ? (
            <Callout tone="warning">Keep this tab open until the import is done.</Callout>
          ) : nothing ? null : (
            <Callout tone="warning">
              {check.changed.length > 0
                ? `${check.changed.length} ${check.changed.length === 1 ? 'file' : 'files'} in the brain will be replaced by the zip's. `
                : ''}
              You can&apos;t undo an import of this size.
            </Callout>
          )}
          <div className="flex flex-col gap-1.5">
            <PathList title="Replaced" paths={check.changed} all />
            <PathList title="New" paths={check.added} />
            <PathList title={CLOUD_LEFT_OUT} paths={check.skipped} />
          </div>
          {nothing ? <p className="text-sm">Nothing changes: the brain already has these files.</p> : null}
          {check.changed.length > 0 && !busy ? <ExportFirst /> : null}
          {/* One wait for each part: a slow one says so. */}
          {busy ? <WaitStatus key={progress.part} text={`Importing part ${progress.part} of ${progress.of}…`} /> : null}
        </div>
      </DrawerBody>
      <DrawerFooter>
        <Button variant="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button
          onClick={() => {
            keepFocus();
            onImport();
          }}
          loading={busy}
          disabled={nothing}
        >
          {busy ? 'Importing…' : failure ? 'Go on' : 'Import'}
        </Button>
      </DrawerFooter>
    </DrawerShell>
  );
}

/**
 * The import of a zip into the brain, after a look at what changes: `choose` reads the preview, and `dialog` (to render) asks
 * Merge or Replace, then imports, with Undo in its toast. The Brain page and the Brain step of the set-up use it, so both go
 * through the same route and its checks. `onImported` hears of an import that changed the brain. `cloud`: a zip that is too big
 * for one request goes in parts. `reading`: the text of the button while the zip is read, else null.
 */
export function useBrainImport({ onImported, cloud = false }: { onImported?: () => void; cloud?: boolean } = {}) {
  const queryClient = useQueryClient();
  const [reading, setReading] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [big, setBig] = useState<BigImport | null>(null);
  const [progress, setProgress] = useState<{ part: number; of: number } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  /** The page that shows the import is gone: no further part goes, as nothing would say so. */
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);
  const [chosen, setChosen] = useState<({ file: Blob; name: string } & Preview) | null>(null);

  const choose = async (file: Blob, name: string) => {
    if (!cloud && file.size > MAX_BRAIN_ZIP_BYTES) {
      toast.error("This zip can't be imported", { description: `It is bigger than ${MAX_BRAIN_ZIP_BYTES / 1024 / 1024} MB.` });
      return;
    }
    setReading('Reading…');
    let refused: unknown = null;
    try {
      const zip = cloud ? await lookAtBig(file, name, setReading, (reason) => (refused = reason)) : null;
      if (zip) {
        // Nothing is left to send: an earlier try that stopped is complete now.
        if (nothingLeft(zip.check)) await endImport(zip.id);
        setFailure(null);
        setBig(zip);
        return;
      }
      setChosen({ file, name, ...(await previewImport(file)) });
    } catch (last) {
      const error = refused ?? last;
      toast.error("This zip can't be imported", { description: error instanceof Error ? error.message : undefined });
    } finally {
      setReading(null);
    }
  };

  const undoNow = async (commit: string) => {
    try {
      const result = await undoImport(commit);
      toast.success('Import undone: the brain is as it was before', { description: result.settingsChanged ? RESTART : undefined });
      await queryClient.invalidateQueries({ queryKey: MADISON_QUERY_KEY });
    } catch (error) {
      toast.error('The undo did not finish', { description: error instanceof Error ? error.message : undefined });
    }
  };

  const importNow = async (mode: BrainImportMode) => {
    if (!chosen) return;
    setImporting(true);
    try {
      const { token, example } = chosen.preview;
      const result = await runImport(chosen.file, mode, mode === 'merge' && example ? example.token : token);
      const { title, description } = importedText(result);
      const commit = result.commit;
      // Longer than the default, so that there is time for Undo.
      toast.success(title, {
        description,
        duration: 15_000,
        action: commit ? { label: 'Undo', onClick: () => void undoNow(commit) } : undefined,
      });
      setChosen(null);
      await queryClient.invalidateQueries({ queryKey: MADISON_QUERY_KEY });
      if (commit) onImported?.();
    } catch (error) {
      toast.error('The import did not finish', { description: error instanceof Error ? error.message : undefined });
    } finally {
      setImporting(false);
    }
  };

  const importParts = async () => {
    if (!big) return;
    setProgress({ part: 1, of: 1 });
    stoppedHere.delete(big.id);
    try {
      const result = await sendParts(big, (part, of) => {
        if (left.current) throw new LeftError();
        setProgress({ part, of });
      });
      toast.success(importedText(result).title);
      setBig(null);
      if (result.commit) onImported?.();
    } catch (error) {
      stoppedHere.add(big.id);
      if (left.current) {
        toast.error('The import stopped', { description: 'Import the same zip again to add the rest.' });
        return;
      }
      setFailure(error instanceof Error ? error.message : 'No answer. Try again.');
      try {
        // What is in stays, and the person looks at what is left before the import goes on.
        const check = await checkImport(big.list);
        setBig({ ...big, check: { ...check, skipped: big.check.skipped } });
        if (nothingLeft(check)) {
          // Only the answer to the last part was lost.
          await endImport(big.id);
          setFailure(null);
        }
      } catch {
        // The list stays as it was: a part whose files changed since then is refused.
      }
    } finally {
      setProgress(null);
      await queryClient.invalidateQueries({ queryKey: MADISON_QUERY_KEY });
    }
  };

  const dialog = big ? (
    <BigImportDialog chosen={big} progress={progress} failure={failure} onCancel={() => setBig(null)} onImport={() => void importParts()} />
  ) : chosen ? (
    <ImportDialog
      fileName={chosen.name}
      preview={chosen.preview}
      mayReplace={chosen.mayReplace}
      cloud={cloud}
      busy={importing}
      onCancel={() => setChosen(null)}
      onImport={(mode) => void importNow(mode)}
    />
  ) : null;
  return { choose, reading, importing: importing || progress !== null, dialog };
}

/** Export and Import of the company brain, for the header of the Brain page (a self-hosted Madison with a company folder, and the cloud). */
export function BrainTransfer({ cloud = false }: { cloud?: boolean }) {
  const { canChat } = useAccess();
  const input = useRef<HTMLInputElement>(null);
  const [exporting, setExporting] = useState(false);
  const { choose, reading, importing, dialog } = useBrainImport({ cloud });

  const exportNow = async () => {
    setExporting(true);
    try {
      await downloadBrain();
    } catch (error) {
      toast.error("The brain wasn't exported", { description: error instanceof Error ? error.message : undefined });
    } finally {
      setExporting(false);
    }
  };

  const pick = (file: File | undefined) => {
    if (input.current) input.current.value = '';
    if (file) void choose(file, file.name);
  };

  return (
    <div className="flex items-center gap-2 pb-2">
      <Tooltip content={EXPORT_HINT}>
        <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void exportNow()} loading={exporting}>
          {exporting ? null : <Download aria-hidden />} {exporting ? 'Exporting…' : 'Export'}
        </Button>
      </Tooltip>
      {canChat ? (
        <>
          <Tooltip content="Imports a zip of a brain, after you see what changes">
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={() => input.current?.click()}
              loading={reading !== null}
              disabled={importing}
            >
              {reading ? null : <Upload aria-hidden />} {reading ?? 'Import'}
            </Button>
          </Tooltip>
          <input
            ref={input}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            aria-label="Zip of a brain to import"
            onChange={(event) => pick(event.target.files?.[0])}
          />
        </>
      ) : null}
      {dialog}
    </div>
  );
}
