/**
 * Gets Claude Code from Anthropic for the cloud sandbox image, when the image is built.
 *
 *   node get-claude-code.mjs <folder>
 *
 * The version and the checksum are the ones of the self-hosted install (infra/docker/claude-code.json, next to this script in
 * the build). The folder gets the program `claude`. A file whose checksum is not the one in claude-code.json stops the build.
 * Cloudflare Containers run linux/amd64 only, so only linux-x64 is fetched.
 */
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLATFORM = 'linux-x64';
const RELEASES = 'https://downloads.claude.ai/claude-code-releases';

const pin = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'claude-code.json'), 'utf8'));
const [folder] = process.argv.slice(2);
if (!folder) throw new Error('usage: node get-claude-code.mjs <folder>');
const wanted = pin.sha256?.[PLATFORM];
if (!/^\d+\.\d+\.\d+$/.test(pin.version ?? '') || !/^[0-9a-f]{64}$/.test(wanted ?? '')) {
  throw new Error('claude-code.json has no version or no linux-x64 checksum');
}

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

const url = `${RELEASES}/${pin.version}/${PLATFORM}/claude`;
const data = await load(url);
const got = createHash('sha256').update(data).digest('hex');
if (got !== wanted) throw new Error(`${url}: the checksum is ${got}, not ${wanted} (claude-code.json)`);
mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, 'claude'), data);
chmodSync(join(folder, 'claude'), 0o755);
console.log(`Claude Code ${pin.version} (${PLATFORM}): checked against claude-code.json`);
