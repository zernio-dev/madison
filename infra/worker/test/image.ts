// The sandbox image's own files of Madison (/opt/madison), made in a folder from the lines of its Dockerfile: a file that the image does
// not get is missing here too.
import { cpSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = fileURLToPath(new URL('../../../', import.meta.url));

/** Where the image has them. */
export const IMAGE_DIR = '/opt/madison';

/** `text` with the sandbox's folders (`names`) as this test's, in one pass and each as a whole name: the test's own path may hold one. */
export const inTest = (text: string, names: Record<string, string>): string =>
  text.replace(new RegExp(`(${Object.keys(names).join('|')})(?![\\w-])`, 'g'), (name) => names[name]!);

export function makeImage(folder: string): void {
  const dockerfile = readFileSync(join(REPO, 'infra/sandbox/Dockerfile'), 'utf8');
  for (const [, from, to] of dockerfile.matchAll(/^COPY (.+) \/opt\/madison\/(\S*)$/gm)) {
    for (const file of from!.split(' '))
      cpSync(join(REPO, file), join(folder, to!, to!.endsWith('/') ? basename(file) : ''), { recursive: true });
  }
}
