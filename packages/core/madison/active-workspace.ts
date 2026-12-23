import { companyConfig } from './company-config.ts';
import type { CompanyConfig } from './company-schema.ts';
import { cloudMode } from './install-mode.ts';
import { NO_WORKSPACE, workspaceContext } from './workspace-context.ts';

/**
 * The workspace the code runs for, and its company settings. A self-hosted install has one: the `workspace.id` and the
 * settings of its madison.yaml. A hosted Madison with many workspaces (MADISON_MODE=cloud) has the one that
 * `withMadisonWorkspace` (workspaces.ts) opened, and outside it none: then these throw, so no read falls back to settings
 * that are not that workspace's.
 */

let installId: string | undefined;

/**
 * The one workspace of a self-hosted install: `workspace.id` in its madison.yaml, `madison` when it names none. Read once:
 * a change of madison.yaml while the app runs does not move the rows to another workspace (company-schema.ts says why).
 */
export function installWorkspaceId(): string {
  installId ??= companyConfig().workspace.id;
  return installId;
}

/** The id of the workspace the code runs for: the one of `withMadisonWorkspace` in cloud mode, else the install's. */
export function activeWorkspaceId(): string {
  const context = workspaceContext();
  if (context) return context.workspaceId;
  if (cloudMode()) throw new Error(NO_WORKSPACE);
  return installWorkspaceId();
}

/** The company settings of that workspace, in the shape of madison.yaml. */
export function activeCompanyConfig(): CompanyConfig {
  const context = workspaceContext();
  if (context) return context.company;
  if (cloudMode()) throw new Error(NO_WORKSPACE);
  return companyConfig();
}
