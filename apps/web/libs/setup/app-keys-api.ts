import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { mcpAddressOn } from '@madison/core/madison/app-keys/app-keys';

import { requireStaffApi, type StaffCaller } from '@/libs/auth';

import { requireSetupApi, requireSetupChange } from './require-setup-api';

const requireOn = () => {
  if (!mcpAddressOn()) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'Not found' });
};

/** The routes of the keys of apps: the owner of a self-hosted Madison, and only where MADISON_MCP_ADDRESS turns the address on. */
export async function requireAppKeys(): Promise<StaffCaller> {
  await requireSetupApi();
  requireOn();
  return requireStaffApi();
}

/** The same for a change, from a page of this app: a key makes no key. */
export async function requireAppKeysChange(request: Request): Promise<StaffCaller> {
  await requireSetupChange(request);
  requireOn();
  return requireStaffApi();
}
