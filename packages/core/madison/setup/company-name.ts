import { z } from 'zod';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { readCompanySettings } from '#company-settings';
import { cloudMode } from '../install-mode';
import { saveCompanyWorkspaceName } from '../services/agent-client';
import { workspaceContext } from '../workspace-context';
import { changeWorkspaceSettings, withSettingsName } from '../workspace-settings-write';
import type { CompanyStatus } from './contract';

/** The name of the company, which a person types on the first-run page. */

/** The example company of examples/company/madison.yaml. Only a file that has both is asked for a name. */
const EXAMPLE = { id: 'acme', name: 'Acme Bikes' } as const;

/** Trimmed, 1 to 80 characters, no control character: the agent service checks the length and the characters. Any other key of the request, an id too, is ignored. */
// eslint-disable-next-line no-control-regex
const nameSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^\u0000-\u001f\u007f]+$/, { error: 'must have no control character' })
    // The page asks again while the file has the example's name, so that name is no answer.
    .refine((name) => name.toLowerCase() !== EXAMPLE.name.toLowerCase(), { error: 'is the name of the example company' }),
});

/**
 * The company of this install as it is now: self-hosted, madison.yaml, not as the process read it at its start; hosted with
 * many workspaces, the settings of the request's workspace (none outside one).
 */
const companyWorkspace = () => (cloudMode() ? workspaceContext()?.company.workspace : readCompanySettings()?.workspace);

/** The file as it is now, not as the process read it at its start: the agent service changes it while this one runs. */
export function readCompanyStatus(): CompanyStatus | null {
  try {
    const workspace = companyWorkspace();
    if (!workspace) return null;
    return { name: workspace.name ?? null, asksName: workspace.id === EXAMPLE.id && workspace.name === EXAMPLE.name };
  } catch {
    return null;
  }
}

/**
 * The company's name for the app to show under the Madison name: the one that setup or the first-run page wrote. Null while the
 * file has none, or still has the example's name: then the app shows nothing in its place. Read at each call, like readCompanyStatus.
 */
export function shownCompanyName(): string | null {
  try {
    const name = companyWorkspace()?.name?.trim();
    return name && name.toLowerCase() !== EXAMPLE.name.toLowerCase() ? name : null;
  } catch {
    return null;
  }
}

/** Gives the company this name. Its id stays: every stored row carries it. */
export async function changeCompanyName(input: unknown): Promise<{ ok: true }> {
  const parsed = nameSchema.safeParse(input);
  if (!parsed.success)
    throw new ApiError({
      code: ErrorCodes.INVALID_FIELD_VALUE,
      status: 400,
      message: 'Type your own company name: 1 to 80 characters, with no line break',
      param: 'name',
    });
  if (cloudMode()) await changeWorkspaceSettings('name', (settings) => withSettingsName(settings, parsed.data.name));
  else await saveCompanyWorkspaceName(parsed.data.name);
  return { ok: true };
}
