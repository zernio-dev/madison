import { parse } from 'yaml';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { parseCompanyConfig } from '../company-schema';
import { applyAgentBrainImport, openAgentBrainExport, previewAgentBrainImport, undoAgentBrainImport } from '../services/agent-client';
import type { BrainImportMode, BrainImportPreview, ImportPlan, ImportResult, UndoResult } from './brain-transfer-types';
import { unreachableAs503 } from './read-brain';

/**
 * The export and the import of the company brain, for the Brain page and the first page of a new install. madison-agentd reads
 * and writes the folder (this app has it read-only) and checks the zip. This side checks the settings that an import would
 * write against the same schema as the scheduler, so an import never leaves Madison with settings that stop its start.
 */

/** The zip of the brain as madison-agentd streams it, with its file name. */
export async function exportBrain(): Promise<{ name: string; body: ReadableStream<Uint8Array> | null }> {
  const response = await unreachableAs503(openAgentBrainExport);
  const name = /filename="([a-z0-9_-]+\.zip)"/i.exec(response.headers.get('content-disposition') ?? '')?.[1] ?? 'company-brain.zip';
  return { name, body: response.body };
}

/** The settings of the zip, as the import would write them, must be settings that Madison starts with. */
function checkSettings(plan: ImportPlan): void {
  if (plan.settings === null) return;
  try {
    parseCompanyConfig({ raw: parse(plan.settings), source: 'madison.yaml of the zip' });
  } catch (error) {
    throw new ApiError({
      code: ErrorCodes.INVALID_FIELD_VALUE,
      status: 400,
      message: error instanceof Error ? error.message : 'madison.yaml of the zip has wrong settings',
    });
  }
}

const withoutSettings = ({ settings: _settings, ...plan }: ImportPlan): BrainImportPreview => plan;

/** What an import of `zip` would do. Nothing changes. */
export async function previewBrainImport(zip: Uint8Array<ArrayBuffer>): Promise<BrainImportPreview> {
  const plan = await unreachableAs503(() => previewAgentBrainImport(zip));
  checkSettings(plan);
  return withoutSettings(plan);
}

/**
 * The import of `zip`, as its preview showed it (`token`): Merge adds and updates, Replace makes the folder the zip. One commit
 * in the company folder, so that git can undo it. The settings are checked again first, on the zip as it is now.
 */
export async function importBrain({
  zip,
  mode,
  token,
}: {
  zip: Uint8Array<ArrayBuffer>;
  mode: BrainImportMode;
  token: string;
}): Promise<ImportResult> {
  const plan = await unreachableAs503(() => previewAgentBrainImport(zip));
  checkSettings(plan);
  if (plan.token !== token)
    throw new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: 'the zip or the brain changed since you looked. Choose the zip again',
    });
  return unreachableAs503(() => applyAgentBrainImport(zip, mode, token));
}

/** Takes back the import `commit`, as the toast of the import offers it: one more commit, while that import is still the last one. */
export const undoBrainImport = (commit: string): Promise<UndoResult> => unreachableAs503(() => undoAgentBrainImport(commit));
