/**
 * Gets Claude Code and the Claude Agent SDK from Anthropic, for the `claude-code` service of compose.yaml. The images do not
 * have them, because their licence does not clearly let others publish them (THIRD_PARTY_NOTICES.md).
 *
 *   /app/install-claude-code      as root, with a volume on each of the two folders below: runs this file, and ends also when node does not
 *
 * Both have a fixed version and a fixed checksum: Claude Code in claude-code.json, the SDK in the lock file of the workspace (pnpm-lock.yaml).
 * What is there already and right stays, so a later start needs no network. Both are downloaded and checked before one of
 * them is replaced, so a start that fails leaves what was there.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { setGlobalProxyFromEnv } from 'node:http';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SDK = 'node_modules/@anthropic-ai/claude-agent-sdk';
const CLAUDE_FOLDER = '/opt/claude-code';
const SDK_FOLDER = `/app/${SDK}`;
/** In the SDK's folder, written last: the checksum of the package that is there. */
const MARK = '.installed';
/** In the SDK's folder too: the new package, before it replaces the old one. */
const NEW = '.new';

async function checksum(algorithm, encoding, path) {
  const hash = createHash(algorithm);
  await pipeline(createReadStream(path), hash);
  return hash.digest(encoding);
}

// Node gives each address of a server 250 ms to connect. On a slow connection every try would fail.
setDefaultAutoSelectFamilyAttemptTimeout(5000);

async function downloadOnce(url, path, patience) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(new Error(`nothing came for ${patience / 1000} seconds`)), patience);
  try {
    const response = await fetch(url, { signal: stop.signal, headers: { 'accept-encoding': 'identity' } });
    if (!response.ok) throw new Error(`the server answered ${response.status}`);
    const watched = async function* (chunks) {
      for await (const chunk of chunks) {
        timer.refresh();
        yield chunk;
      }
    };
    await pipeline(response.body, watched, createWriteStream(path));
  } finally {
    clearTimeout(timer);
    // Else the rest of an error's answer, which nobody reads, keeps this process alive.
    stop.abort();
  }
}

/** 300 MB over a home connection can break halfway or stand still, and without it Madison does not start: so any error is tried again. */
async function download(url, path, { retries, patience }) {
  // Docker can give a container the proxy of this computer, and node does not use it by itself.
  try {
    setGlobalProxyFromEnv();
  } catch {
    // Without node's own message: it can be the whole address, with the password.
    throw new Error('HTTPS_PROXY or HTTP_PROXY is not an address such as http://host:port');
  }
  for (let failed = 0; ; failed += 1) {
    try {
      return await downloadOnce(url, path, patience);
    } catch (error) {
      if (failed >= retries) {
        // What went wrong is in the innermost cause: fetch, and a proxy that refuses, put a general message around it.
        let reason = error;
        while (reason.cause?.message || reason.cause?.code) reason = reason.cause;
        throw new Error(`could not download ${url}: ${reason.message || reason.code}`);
      }
      await sleep(1000 * 2 ** failed);
    }
  }
}

/** Gets the new program and returns what puts it in place, or null when the right one is there. */
async function prepareClaude({ version, sha256 }, platform, folder, releases, patiently) {
  const wanted = sha256[platform];
  if (!wanted) throw new Error(`no Claude Code for ${platform}`);
  const path = join(folder, 'claude');
  if (existsSync(path) && (await checksum('sha256', 'hex', path)) === wanted) return null;
  const fresh = `${path}.new`;
  rmSync(fresh, { force: true });
  await download(`${releases}/${version}/${platform}/claude`, fresh, patiently);
  if ((await checksum('sha256', 'hex', fresh)) !== wanted) {
    rmSync(fresh, { force: true });
    throw new Error(`Claude Code ${version} has the wrong checksum`);
  }
  // To run, not to read: Linux then closes the environment of the running program, which has the login (Dockerfile).
  chmodSync(fresh, 0o711);
  return () => renameSync(fresh, path);
}

/** The same for the SDK. */
async function prepareSdk({ resolved, integrity, version }, folder, patiently) {
  const mark = join(folder, MARK);
  if (existsSync(mark) && readFileSync(mark, 'utf8') === integrity) return null;
  const fresh = join(folder, NEW);
  rmSync(fresh, { recursive: true, force: true });
  mkdirSync(fresh);
  const archive = join(fresh, '.package.tgz');
  await download(resolved, archive, patiently);
  if (!integrity?.startsWith('sha512-') || `sha512-${await checksum('sha512', 'base64', archive)}` !== integrity) {
    rmSync(fresh, { recursive: true, force: true });
    throw new Error(`the Claude Agent SDK ${version} has the wrong checksum`);
  }
  execFileSync('tar', ['-xzf', archive, '-C', fresh, '--strip-components=1', '--no-same-owner', '--no-same-permissions']);
  rmSync(archive);
  return () => {
    // The folder is the mount point of a volume, so its content is replaced and not the folder. Without the mark, a start
    // after a stop halfway does this again.
    rmSync(mark, { force: true });
    for (const name of readdirSync(folder)) if (name !== NEW) rmSync(join(folder, name), { recursive: true, force: true });
    for (const name of readdirSync(fresh)) renameSync(join(fresh, name), join(folder, name));
    rmSync(fresh, { recursive: true });
    writeFileSync(mark, integrity);
  };
}

/**
 * The lock file's entry for the SDK, in the form that install() reads: version, address and checksum. The lock is pnpm-lock.yaml;
 * its `packages:` section has one line `'<name>@<version>':` with `resolution: {integrity: sha512-...}` under it.
 */
export function sdkOfLock(text) {
  const found = text.match(
    /^ {2}'?@anthropic-ai\/claude-agent-sdk@(\d[^':(]*)'?:\n {4}resolution: \{integrity: (sha512-[A-Za-z0-9+/]+={0,2})\}/m,
  );
  if (!found) return { packages: {} };
  const [, version, integrity] = found;
  return {
    packages: {
      [SDK]: {
        version,
        integrity,
        resolved: `https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-${version}.tgz`,
      },
    },
  };
}

export async function install({
  release,
  lock,
  platform,
  claudeFolder,
  sdkFolder,
  releases = 'https://downloads.claude.ai/claude-code-releases',
  retries = 5,
  patience = 30_000,
  log = console.log,
}) {
  process.umask(0o022);
  mkdirSync(claudeFolder, { recursive: true });
  mkdirSync(sdkFolder, { recursive: true });
  const sdk = lock.packages[SDK];
  if (!sdk) throw new Error('the lock file has no Claude Agent SDK');
  const placeClaude = await prepareClaude(release, platform, claudeFolder, releases, { retries, patience });
  const placeSdk = await prepareSdk(sdk, sdkFolder, { retries, patience });
  placeClaude?.();
  placeSdk?.();
  log(`Claude Code ${release.version}: ${placeClaude ? 'installed from downloads.claude.ai' : 'is there'}`);
  log(`Claude Agent SDK ${sdk.version}: ${placeSdk ? 'installed from registry.npmjs.org' : 'is there'}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
  try {
    await install({
      release: readJson(join(HERE, 'claude-code.json')),
      lock: sdkOfLock(readFileSync(join(HERE, 'pnpm-lock.yaml'), 'utf8')),
      platform: `linux-${process.arch}`,
      claudeFolder: CLAUDE_FOLDER,
      sdkFolder: SDK_FOLDER,
    });
  } catch (error) {
    console.error(`FATAL ${error.message}`);
    process.exitCode = 1;
  }
  // For infra/docker/install-claude-code, which ends this process when the exit below hangs.
  if (process.env.MADISON_INSTALL_RESULT) writeFileSync(process.env.MADISON_INSTALL_RESULT, String(process.exitCode ?? 0));
  // Node would go on for as long as it tries to reach a proxy that does not answer.
  process.exit();
}
