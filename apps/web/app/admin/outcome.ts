import { CAP_NAMES } from '@madison/core/limits/policy';

/** The rule of a workspace id (madison_workspaces): a form that sends anything else is refused before any query. */
export const WORKSPACE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const DONE = {
  suspended: 'Suspended',
  resumed: 'Resumed',
  flag_cleared: 'Flag cleared',
  caps_saved: 'Caps saved',
  service_stopped: 'Madison is stopped for everyone. What runs now ends within a minute',
  service_started: 'The stop of this page is over',
} as const;
export type DoneCode = keyof typeof DONE;

const ERRORS = {
  no_workspace: 'No such workspace.',
  deleting: 'The workspace is being deleted.',
  not_settable: 'That cap cannot be set for one workspace.',
  no_reason: 'Nothing was changed. Write why.',
  not_confirmed: 'Nothing was changed. Type STOP to stop Madison for everyone.',
  bad_cap: 'A cap must be a number, 0 or more (a whole number for counts).',
} as const;
export type ErrorCode = keyof typeof ERRORS;

const isKey = <T extends object>(table: T, key: string | undefined): key is Extract<keyof T, string> =>
  key !== undefined && Object.hasOwn(table, key);

/**
 * The line the page shows after an action. The address carries only codes, a workspace id and a cap name, each checked
 * against a fixed list, so a link made by someone else cannot put its own words on the page.
 */
export function outcomeMessage(params: { done?: string; error?: string; ws?: string; cap?: string }): {
  kind: 'done' | 'error';
  text: string;
} | null {
  if (isKey(ERRORS, params.error)) {
    const cap = params.cap && (CAP_NAMES as readonly string[]).includes(params.cap) ? ` (${params.cap})` : '';
    return { kind: 'error', text: `${ERRORS[params.error]}${cap}` };
  }
  if (isKey(DONE, params.done)) {
    const ws = params.ws && WORKSPACE_ID.test(params.ws) ? `: ${params.ws}` : '';
    return { kind: 'done', text: `${DONE[params.done]}${ws}` };
  }
  return null;
}
