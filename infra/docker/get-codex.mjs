/**
 * Gets OpenAI's Codex (Apache-2.0) for the agent image, when the image is built. MADISON_PROVIDER=codex runs chats on it.
 *
 *   node get-codex.mjs <amd64|arm64> <folder>
 *
 * The version and the checksums are fixed in codex.json. The folder gets the program `codex`, the program
 * `codex-code-mode-host` (Codex starts it from its own folder to run tools), and Codex's LICENSE and NOTICE. A file whose
 * checksum is not the one in codex.json stops the build.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pin = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'codex.json'), 'utf8'));
const [docker, folder] = process.argv.slice(2);
const arch = { amd64: 'x86_64', arm64: 'aarch64' }[docker];
if (!arch || !folder) throw new Error('usage: node get-codex.mjs <amd64|arm64> <folder>');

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

async function get(url, sha256) {
  const data = await load(url);
  const got = createHash('sha256').update(data).digest('hex');
  if (got !== sha256) throw new Error(`${url}: the checksum is ${got}, not ${sha256} (codex.json)`);
  return data;
}

const tag = `rust-v${pin.version}`;
const work = mkdtempSync(join(tmpdir(), 'codex-'));
mkdirSync(folder, { recursive: true });
for (const program of ['codex', 'codex-code-mode-host']) {
  const name = `${program}-${arch}-unknown-linux-musl`;
  const archive = join(work, `${program}.tar.gz`);
  writeFileSync(archive, await get(`https://github.com/openai/codex/releases/download/${tag}/${name}.tar.gz`, pin.sha256[program][arch]));
  execFileSync('tar', ['-xzf', archive, '-C', work, name]);
  renameSync(join(work, name), join(folder, program));
}
for (const file of ['LICENSE', 'NOTICE'])
  writeFileSync(join(folder, file), await get(`https://raw.githubusercontent.com/openai/codex/${tag}/${file}`, pin.sha256[file]));
console.log(`Codex ${pin.version} (${arch}): checked against codex.json`);
