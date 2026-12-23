import { ErrorCodes } from '../api/error-codes';
import { ApiError } from '../api/errors';

/** The workspace is being deleted, or is deleted (its row stays, `deleting`): nothing reads or writes in it any more. */
export class WorkspaceDeletedError extends ApiError {
  constructor() {
    super({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message: 'This workspace is being deleted.' });
    this.name = 'WorkspaceDeletedError';
  }
}

/** Whether `error`, or what it wraps (drizzle wraps a failed query), says that the workspace is being deleted. */
export function isWorkspaceDeleted(error: unknown): boolean {
  for (let at = error, depth = 0; at instanceof Error && depth < 5; at = at.cause, depth += 1)
    if (at instanceof WorkspaceDeletedError) return true;
  return false;
}
