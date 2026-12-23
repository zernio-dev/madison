// Client-safe and Workers-safe: no node imports. What an import leaves out of a zip, for the R2 store and for the page that
// sends a big zip in parts (import-parts.ts): both must see the same files.

import { isHidden } from './paths';

/** The settings of a self-hosted Madison. A cloud workspace has them in its database. */
const SETTINGS = 'madison.yaml';
export const isEnvFile = (path: string) => /(^|\/)[^/]*\.env(\.[^/]*)?$/i.test(path);
const outOfBrain = (path: string) => path.split('/').some(isHidden) || path === '__MACOSX' || path.startsWith('__MACOSX/');
/** The cloud's settings are in its database, and a file of settings can hold a secret: neither is a brain file there. */
export const isLeftOut = (path: string) => outOfBrain(path) || path === SETTINGS || isEnvFile(path);

/** A zip with every file under one folder, which has the settings or CLAUDE.md: that folder is the brain. */
function withoutTopFolder(paths: string[]): string | null {
  const tops = new Set(paths.map((path) => path.split('/')[0]));
  if (tops.size !== 1 || paths.some((path) => !path.includes('/'))) return null;
  const [top] = [...tops];
  return paths.includes(`${top}/${SETTINGS}`) || paths.includes(`${top}/CLAUDE.md`) ? `${top}/` : null;
}

/** The path in the brain of each path of a zip. */
export function brainPathsOf(paths: string[]): (path: string) => string {
  const top = withoutTopFolder(paths.filter((path) => !outOfBrain(path)));
  return (path) => (top && path.startsWith(top) ? path.slice(top.length) : path).normalize('NFC');
}
