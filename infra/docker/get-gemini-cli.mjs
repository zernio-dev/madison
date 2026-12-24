/**
 * Gets Google's Gemini CLI (Apache-2.0) for the agent image, when the image is built. The Gemini runtime
 * (apps/server/src/runtime/gemini.ts) runs it in ACP mode.
 *
 *   node get-gemini-cli.mjs <folder>
 *
 * The version and the checksum of npm's package file are fixed in gemini-cli.json. The CLI is one JavaScript bundle with
 * no dependency it needs, so one file serves every architecture; its optional parts (a system keychain, a terminal for
 * its shell tool) are left out, as Madison uses neither. The folder gets the bundle, package.json and the LICENSE. A
 * file whose checksum is not the one in gemini-cli.json stops the build.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pin = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'gemini-cli.json'), 'utf8'));
const [folder] = process.argv.slice(2);
if (!folder) throw new Error('usage: node get-gemini-cli.mjs <folder>');

/** The file at `url`. A server that is busy (429, 5xx) or a connection that breaks gets three more tries; any other answer stops at once. */
async function load(url) {
  for (const seconds of [5, 20, 60, 0]) {
    let problem;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(600_000) });
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      problem = new Error(`${url}: the server answered ${response.status}`);
      if (response.status !== 429 && response.status < 500) throw Object.assign(problem, { final: true });
    } catch (error) {
      problem = error;
    }
    if (problem.final || !seconds) throw problem;
    console.error(`${problem.message}. Next try in ${seconds} seconds.`);
    await new Promise((done) => setTimeout(done, seconds * 1000));
  }
}

const url = `https://registry.npmjs.org/@google/gemini-cli/-/gemini-cli-${pin.version}.tgz`;
const data = await load(url);
const got = createHash('sha256').update(data).digest('hex');
if (got !== pin.sha256.package) throw new Error(`${url}: the checksum is ${got}, not ${pin.sha256.package} (gemini-cli.json)`);

const work = mkdtempSync(join(tmpdir(), 'gemini-cli-'));
writeFileSync(join(work, 'package.tgz'), data);
execFileSync('tar', [
  '-xzf',
  join(work, 'package.tgz'),
  '--no-same-owner',
  '-C',
  work,
  'package/bundle',
  'package/package.json',
  'package/LICENSE',
]);
const version = JSON.parse(readFileSync(join(work, 'package', 'package.json'), 'utf8')).version;
if (version !== pin.version) throw new Error(`${url}: the package is version ${version}, not ${pin.version}`);
mkdirSync(dirname(folder), { recursive: true });
renameSync(join(work, 'package'), folder);
console.log(`Gemini CLI ${pin.version}: checked against gemini-cli.json`);
