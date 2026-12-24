/**
 * The spend caps and abuse limits of a hosted Madison (MADISON_MODE=cloud). The hosting platform has
 * no hard billing cap, so Madison enforces these itself (enforce.ts). The numbers here are the public defaults. A
 * service sets its own values with the `MADISON_CAP_*` environment variables, and staff can raise the
 * caps of one workspace on the admin page (a per-workspace override). A self-hosted Madison reads none of this.
 *
 * Each cap keeps the unit of its variable (hours, minutes, MB): the code converts where it compares.
 */

type Env = Record<string, string | undefined>;

/**
 * `workspace`: one workspace; staff can override it for one workspace. `user`: like `workspace`, and the workspace's own
 * people can change it too (the token cap protects their own bill). `global`: all workspaces together; no override.
 */
export type CapScope = 'workspace' | 'user' | 'global';

type CapSpec = {
  env: string;
  default: number;
  integer: boolean;
  scope: CapScope;
  /** For the admin page, with `{n}` for the value. */
  label: string;
  /** The same for the people of a workspace (`capWords`), in words that they know: for a value of 1, and for any other. */
  words?: readonly [string, string];
  /** For the admin page only: how the cap counts, when that is not plain. */
  note?: string;
};

export const CAP_SPECS = {
  infraUsdPerMonth: {
    env: 'MADISON_CAP_INFRA_USD_PER_MONTH',
    default: 2,
    integer: false,
    scope: 'workspace',
    label: '${n} of use per month',
    words: ['${n} of use a month', '${n} of use a month'],
  },
  sandboxHoursPerDay: {
    env: 'MADISON_CAP_SANDBOX_HOURS_PER_DAY',
    default: 2,
    integer: false,
    scope: 'workspace',
    label: '{n} hours of agent time per day',
    words: ['{n} hour of agent time a day', '{n} hours of agent time a day'],
  },
  /** Three chats and one job at once: chats leave one place for a job (infra/worker/src/workspace.ts). */
  sandboxes: {
    env: 'MADISON_CAP_SANDBOXES',
    default: 4,
    integer: true,
    scope: 'workspace',
    label: '{n} chats and jobs at a time',
    words: ['{n} chat or job at a time', '{n} chats and jobs at a time'],
  },
  turnMinutes: { env: 'MADISON_CAP_TURN_MINUTES', default: 10, integer: false, scope: 'workspace', label: '{n} minutes per chat turn' },
  jobMinutes: { env: 'MADISON_CAP_JOB_MINUTES', default: 15, integer: false, scope: 'workspace', label: '{n} minutes per job' },
  turnsPerHour: {
    env: 'MADISON_CAP_TURNS_PER_HOUR',
    default: 60,
    integer: true,
    scope: 'workspace',
    label: '{n} chat turns per hour',
    words: ['{n} message an hour', '{n} messages an hour'],
  },
  turnsPerDay: {
    env: 'MADISON_CAP_TURNS_PER_DAY',
    default: 300,
    integer: true,
    scope: 'workspace',
    label: '{n} chat turns per day',
    words: ['{n} message a day', '{n} messages a day'],
  },
  sweepsPerHour: {
    env: 'MADISON_CAP_SWEEPS_PER_HOUR',
    default: 1,
    integer: true,
    scope: 'workspace',
    label: '{n} sweep per hour',
    words: ['{n} check an hour', '{n} checks an hour'],
  },
  jobRunsPerDay: {
    env: 'MADISON_CAP_JOB_RUNS_PER_DAY',
    default: 20,
    integer: true,
    scope: 'workspace',
    label: '{n} job runs per day',
    words: ['{n} job a day', '{n} jobs a day'],
  },
  storageMb: { env: 'MADISON_CAP_STORAGE_MB', default: 500, integer: false, scope: 'workspace', label: '{n} MB of brain and images' },
  fileMb: { env: 'MADISON_CAP_FILE_MB', default: 25, integer: false, scope: 'workspace', label: '{n} MB per file' },
  emailsPerDay: {
    env: 'MADISON_CAP_EMAILS_PER_DAY',
    default: 20,
    integer: true,
    scope: 'workspace',
    label: '{n} emails per day',
    words: ['{n} email a day', '{n} emails a day'],
  },
  webFetchesPerDay: {
    env: 'MADISON_CAP_WEB_FETCHES_PER_DAY',
    default: 200,
    integer: true,
    scope: 'workspace',
    label: '{n} web fetches per day',
    words: ['{n} web page a day', '{n} web pages a day'],
  },
  webSearchesPerTurn: {
    env: 'MADISON_CAP_WEB_SEARCHES_PER_TURN',
    default: 5,
    integer: true,
    scope: 'workspace',
    label: '{n} web searches per chat turn',
  },
  modelTokensPerDay: {
    env: 'MADISON_CAP_MODEL_TOKENS_PER_DAY',
    default: 2_000_000,
    integer: true,
    scope: 'user',
    label: '{n} model tokens per day',
    // Only a limit of 0 is said with its number.
    words: ['{n} of AI use a day', '{n} of AI use a day'],
    // infra/worker/src/model-usage.ts: the CLIs send the whole context again on each step, mostly from the cache.
    note: 'A cached input token counts as 0.1 token (its price is about a tenth).',
  },
  signUpsPerDay: { env: 'MADISON_CAP_SIGNUPS_PER_DAY', default: 200, integer: true, scope: 'global', label: '{n} new workspaces per day' },
  infraUsdPerDayTotal: {
    env: 'MADISON_CAP_INFRA_USD_PER_DAY_TOTAL',
    default: 100,
    integer: false,
    scope: 'global',
    label: '${n} of infrastructure per day for all workspaces',
  },
  cpuGuardPercent: {
    env: 'MADISON_CAP_CPU_GUARD_PERCENT',
    default: 80,
    integer: false,
    scope: 'global',
    label: 'more than {n}% CPU with no turn or job',
  },
  cpuGuardMinutes: {
    env: 'MADISON_CAP_CPU_GUARD_MINUTES',
    default: 5,
    integer: false,
    scope: 'global',
    label: 'for {n} minutes',
  },
} as const satisfies Record<string, CapSpec>;

export type CapName = keyof typeof CAP_SPECS;
export type Caps = Record<CapName, number>;
/** The caps that staff can set for one workspace. */
export type WorkspaceCapName = { [K in CapName]: (typeof CAP_SPECS)[K]['scope'] extends 'global' ? never : K }[CapName];
export type CapOverrides = Partial<Record<WorkspaceCapName, number>>;

export const CAP_NAMES = Object.keys(CAP_SPECS) as CapName[];
export const WORKSPACE_CAP_NAMES = CAP_NAMES.filter((name) => CAP_SPECS[name].scope !== 'global') as WorkspaceCapName[];
/** The caps that a workspace's own people may change (Settings), next to staff. */
export const USER_CAP_NAMES = CAP_NAMES.filter((name) => CAP_SPECS[name].scope === 'user') as WorkspaceCapName[];

/** The share of the monthly infra cap at which the state of the workspace is `warning` (`SpendState` in enforce.ts). */
export const SPEND_WARNING_SHARE = 0.8;

/** A wrong cap value. Its message names the variable or the cap, never anything else. */
export class CapConfigError extends Error {
  override name = 'CapConfigError';
  /** The cap or variable it is about, when there is one. */
  constructor(
    message: string,
    readonly cap?: string,
  ) {
    super(message);
  }
}

function parseCap(name: CapName, raw: unknown, source: string): number {
  const spec = CAP_SPECS[name];
  const value = typeof raw === 'string' ? Number(raw.trim()) : raw;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (spec.integer && !Number.isInteger(value)))
    throw new CapConfigError(`${source} must be ${spec.integer ? 'a whole number' : 'a number'}, 0 or more`, source);
  return value;
}

/**
 * The caps of the install: each default, or its `MADISON_CAP_*` variable when that is set. A wrong value throws: a typo in a
 * hosted cap must not quietly become no cap or the default. The config check (packages/config) catches it at start too.
 */
export function readCaps(env: Env): Caps {
  const caps = {} as Caps;
  for (const name of CAP_NAMES) {
    const spec = CAP_SPECS[name];
    const raw = env[spec.env];
    caps[name] = raw === undefined || raw.trim() === '' ? spec.default : parseCap(name, raw, spec.env);
  }
  return caps;
}

/**
 * Checks a per-workspace override as staff or a person sent it: only caps that a workspace may have of its own, each a
 * number 0 or more. `allowed` narrows the names (a person may change only `USER_CAP_NAMES`).
 */
export function parseOverrides(input: unknown, allowed: readonly WorkspaceCapName[] = WORKSPACE_CAP_NAMES): CapOverrides {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new CapConfigError('The caps must be an object');
  const overrides: CapOverrides = {};
  for (const [name, raw] of Object.entries(input)) {
    if (!(allowed as readonly string[]).includes(name)) throw new CapConfigError(`${name} cannot be set for one workspace`, name);
    overrides[name as WorkspaceCapName] = parseCap(name as CapName, raw, name);
  }
  return overrides;
}

/**
 * The valid part of stored overrides. One that is no longer valid (a cap that became global, a bad number) is left out,
 * so the install's cap counts for it.
 */
export function storedOverrides(stored: unknown): CapOverrides {
  const overrides: CapOverrides = {};
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return overrides;
  for (const [name, raw] of Object.entries(stored)) {
    if (!(WORKSPACE_CAP_NAMES as readonly string[]).includes(name)) continue;
    try {
      overrides[name as WorkspaceCapName] = parseCap(name as CapName, raw, name);
    } catch {
      // Not a valid override: the base cap stays.
    }
  }
  return overrides;
}

/** The caps of one workspace: the install's caps with the workspace's valid overrides on top. */
export function effectiveCaps(base: Caps, overrides: unknown): Caps {
  return { ...base, ...storedOverrides(overrides) };
}

/** The admin page's note on how a cap counts, or null. */
export function capNote(name: CapName): string | null {
  return (CAP_SPECS[name] as CapSpec).note ?? null;
}

/** `label` of a cap with its value, for staff: "60 chat turns per hour". */
export function capLabel(name: CapName, value: number): string {
  return CAP_SPECS[name].label.replace('{n}', value.toLocaleString('en-US'));
}

/** A cap with its value, for the people of a workspace: "60 messages an hour". */
export function capWords(name: CapName, value: number): string {
  const { words, label } = CAP_SPECS[name] as CapSpec;
  return (words ? words[value === 1 ? 0 : 1] : label).replace('{n}', value.toLocaleString('en-US'));
}
