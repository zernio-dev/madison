/**
 * Gets OpenAI's Codex (Apache-2.0) for the agent image, when the image is built. MADISON_PROVIDER=codex runs chats on it.
 *
 *   node get-codex.mjs <amd64|arm64> <folder>
 *
 * The version and the checksums are fixed in codex.json. The folder gets the program `codex`, and Codex's LICENSE and
 * NOTICE. A file whose checksum is not the one in codex.json stops the build.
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

async function get(url, sha256) {
  const response = await fetch(url, { signal: AbortSignal.timeout(600_000) });
  if (!response.ok) throw new Error(`${url}: the server answered ${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  const got = createHash('sha256').update(data).digest('hex');
  if (got !== sha256) throw new Error(`${url}: the checksum is ${got}, not ${sha256} (codex.json)`);
  return data;
}

const tag = `rust-v${pin.version}`;
const name = `codex-${arch}-unknown-linux-musl`;
const work = mkdtempSync(join(tmpdir(), 'codex-'));
writeFileSync(
  join(work, 'codex.tar.gz'),
  await get(`https://github.com/openai/codex/releases/download/${tag}/${name}.tar.gz`, pin.sha256[arch]),
);
execFileSync('tar', ['-xzf', join(work, 'codex.tar.gz'), '-C', work, name]);
mkdirSync(folder, { recursive: true });
renameSync(join(work, name), join(folder, 'codex'));
for (const file of ['LICENSE', 'NOTICE'])
  writeFileSync(join(folder, file), await get(`https://raw.githubusercontent.com/openai/codex/${tag}/${file}`, pin.sha256[file]));
console.log(`Codex ${pin.version} (${arch}): checked against codex.json`);
