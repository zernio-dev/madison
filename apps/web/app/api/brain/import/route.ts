import { NextResponse } from 'next/server';
import { z } from 'zod';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { logger } from '@madison/core/logger';
import { brainImported } from '@madison/core/madison';
import { brainStore } from '@madison/core/madison/brain/store';
import { MAX_IMPORT_FILES } from '@madison/core/madison/brain/store/import-parts';
import type { BrainStore, ZipUpload } from '@madison/core/madison/brain/store/types';

import { BODY_LIMITS } from '@/libs/api/body';
import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { mayReplaceBrain, requireBrainTransferChange } from '@/libs/setup/require-setup-api';

export const maxDuration = 300;

const HASH = /^[0-9a-f]{64}$/;

/** The files of a big zip, for the check before its first part. */
const listSchema = z.object({
  files: z
    .array(z.object({ path: z.string().max(1024), size: z.number().int().nonnegative(), sha256: z.string().regex(HASH) }))
    .min(1)
    .max(MAX_IMPORT_FILES * 2),
});

const invalid = (message: string, param?: string) => new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, status: 400, message, param });

/** `use` with the zip of the request. In the cloud the zip goes to the workspace's bucket as it comes in, never into memory. */
async function withZip<T>(request: Request, store: BrainStore, use: (zip: ZipUpload) => Promise<T>): Promise<T> {
  if (!store.withUpload) return use(await readZip(request, store.maxZipBytes));
  const size = Number(request.headers.get('content-length') ?? NaN);
  if (!request.body || size === 0) throw invalid('Choose a zip file');
  if (!Number.isSafeInteger(size) || size < 0) throw invalid('The request does not say how long the zip is');
  return store.withUpload({ body: request.body, size }, use);
}

/** The zip of the request, at most `limit` bytes (the store's): a bigger one is refused before all of it is read. */
async function readZip(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const tooBig = () => invalid(`The file is bigger than ${limit / 1024 / 1024} MB`);
  if (Number(request.headers.get('content-length') ?? '0') > limit) throw tooBig();
  const reader = request.body?.getReader();
  if (!reader) throw invalid('Choose a zip file');
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel().catch(() => {});
      throw tooBig();
    }
    chunks.push(value);
  }
  if (length === 0) throw invalid('Choose a zip file');
  const zip = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    zip.set(chunk, at);
    at += chunk.byteLength;
  }
  return zip;
}

/** The files are in the brain by now: a set-up that does not note it stops nobody. */
const noteImport = () => brainImported().catch(() => logger.warn('[brain/import] the step of the brain is not kept as done'));

/**
 * The import of a zip into the company brain, in two calls with the same zip as the body:
 * `?mode=preview` says what would change (nothing is written), then `?mode=merge|replace&token=<the preview's token>` does it,
 * as one git commit in the company folder. `?mode=undo&commit=<the import's commit>`, with no body, takes it back (the Undo of the
 * toast) while it is still the last commit. Only the signed-in owner of a self-hosted Madison, from a page of this app (the
 * Origin check of every change of the set-up). madison-agentd checks the zip; this side checks the settings it would write.
 * In the cloud: a member of the workspace, from a page of this app, into that workspace's files in R2 (store/r2.ts); `replace`, which
 * removes files, for an owner only, and the preview says so (`mayReplace`). There, a
 * zip too big for one request goes in parts (store/import-parts.ts): `?mode=check` with the list of its files as JSON says what
 * would change, `?mode=part&id=<hash>&done=500&total=1200&seen=<hash>` with one part as the body merges it, and `?mode=end&id=<hash>` says that the import is
 * over, finished or not.
 */
export const POST = withApiErrors('brain/import', async (request: Request) => {
  const author = await requireBrainTransferChange(request);
  const store = await brainStore();
  const params = new URL(request.url).searchParams;
  const mode = params.get('mode');
  if (mode === 'undo') {
    const commit = params.get('commit') ?? '';
    if (!/^[0-9a-f]{40}$/.test(commit)) throw invalid('commit must be the one of the import', 'commit');
    return NextResponse.json({ result: await store.undoImport(commit, author) }, { headers: NO_STORE });
  }
  if ((mode === 'check' || mode === 'part' || mode === 'end') && store.checkImport && store.importPart && store.endImport) {
    if (mode === 'check') {
      const input = await readJsonBody(request, BODY_LIMITS.BRAIN_IMPORT_LIST);
      const parsed = listSchema.safeParse(input);
      if (!parsed.success) throw zodToApiError(parsed.error, { input });
      return NextResponse.json({ check: await store.checkImport(parsed.data.files) }, { headers: NO_STORE });
    }
    const id = params.get('id') ?? '';
    if (!HASH.test(id)) throw invalid('id must be the id of an import', 'id');
    if (mode === 'end') {
      await store.endImport(id);
      return NextResponse.json({ ok: true }, { headers: NO_STORE });
    }
    const seen = params.get('seen') ?? '';
    if (!HASH.test(seen)) throw invalid('seen must be the hash of what the person saw', 'seen');
    const [done, total] = [Number(params.get('done')), Number(params.get('total'))];
    if (!(Number.isInteger(done) && Number.isInteger(total) && done >= 1 && done <= total && total <= MAX_IMPORT_FILES))
      throw invalid('done must be a part of total', 'done');
    const { importPart } = store;
    const result = await withZip(request, store, (zip) => importPart.call(store, { zip, seen, id, done, total, author }));
    if (done === total) await noteImport();
    return NextResponse.json({ result }, { headers: NO_STORE });
  }
  if (mode !== 'preview' && mode !== 'merge' && mode !== 'replace') throw invalid('mode must be preview, merge, replace or undo', 'mode');
  const token = params.get('token') ?? '';
  if (mode !== 'preview' && !/^[0-9a-f]{64}$/.test(token)) throw invalid('token must be the one of the preview', 'token');
  const mayReplace = mode === 'merge' || (await mayReplaceBrain());
  if (mode === 'replace' && !mayReplace)
    throw new ApiError({
      code: ErrorCodes.INSUFFICIENT_PERMISSIONS,
      status: 403,
      message: 'Only the owner of the workspace can replace the brain. Use Merge, which keeps the other files',
    });
  if (mode === 'preview') {
    const preview = await withZip(request, store, (zip) => store.previewImport(zip));
    return NextResponse.json({ preview, mayReplace }, { headers: NO_STORE });
  }
  const result = await withZip(request, store, (zip) => store.importZip({ zip, mode, token, author }));
  await noteImport();
  return NextResponse.json({ result }, { headers: NO_STORE });
});
