// What the update notice takes from GitHub and from the settings of the install, read with care: pure, for the page and the routes.

const REPOSITORY = 'https://github.com/zernio-dev/madison';
/** GitHub answers this address with a redirect to the page of the newest release. */
export const NEWEST_RELEASE = `${REPOSITORY}/releases/latest`;
/** How a person updates, for an install that does not say its own command. */
export const UPDATE_GUIDE = `${REPOSITORY}/blob/main/docs/user/self-hosting.md#update`;

const PART = '(0|[1-9][0-9]{0,5})';
const VERSION = new RegExp(`^${PART}\\.${PART}\\.${PART}$`);
const RELEASE_PAGE = `${REPOSITORY}/releases/tag/v`;

/** The three numbers of `0.1.3`, or null for any other text. */
function numbersOf(version: unknown): [number, number, number] | null {
  const parts = typeof version === 'string' ? VERSION.exec(version) : null;
  return parts ? [Number(parts[1]), Number(parts[2]), Number(parts[3])] : null;
}

/** A version that was read from somewhere, built again from its three numbers. Null when it has any other form. */
export const versionOf = (text: unknown): string | null => numbersOf(text)?.join('.') ?? null;

/** The version that the redirect names. Only the page of a release of Madison counts: any other address is no answer. */
export function versionOfRedirect(location: string | null): string | null {
  return location?.startsWith(RELEASE_PAGE) ? versionOf(location.slice(RELEASE_PAGE.length)) : null;
}

/** The page of a release, with what is new in it. */
export const releasePage = (version: string): string => `${RELEASE_PAGE}${version}`;

/** Whether `version` is newer than `than`, as numbers: 0.1.10 is newer than 0.1.9. */
export function isNewer(version: string, than: string): boolean {
  const [a, b] = [numbersOf(version), numbersOf(than)];
  if (!a || !b) return false;
  const at = a.findIndex((part, index) => part !== b[index]);
  return at >= 0 && a[at] > b[at];
}

/** The place of the version in the command of a git clone, as scripts/setup writes it. */
const TAG = /(?<= git checkout )\{version\}(?= && scripts\/setup$)/;

/** The command of this install (MADISON_UPDATE_COMMAND, from scripts/setup) for one version. Null when the install does not say one. */
export function updateCommand(setting: string | undefined, version: string): string | null {
  return setting?.trim().replace(TAG, `v${version}`) || null;
}
