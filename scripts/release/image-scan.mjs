#!/usr/bin/env node
/**
 * Looks in a built image for what it must not hold. It reads every layer on its own, so it also finds a file that a later
 * layer deletes, and the image's settings and history.
 *
 *   node scripts/release/image-scan.mjs [--strict] <folder of an OCI image>...
 *
 * In every file of every layer:
 * - names that no image may have (.env, .git, a login file), company files, and the private paths of private-paths.txt;
 * - Claude Code and the Claude Agent SDK, because their licence does not clearly let others publish them;
 * - the form of a key or token, and the text in IMAGE_SCAN_CANARY. The release workflow puts that text in files that must
 *   stay out.
 * In our own files (/app without node_modules and .next) and the settings also the two scans of the public tree: secret-scan and
 * private-data-check, with the company's words from MADISON_PRIVATE_WORDS. In .next, which has code of others, only the
 * company's words.
 *
 * A finding fails (exit 1). Private words only report without --strict. With it they fail too, and the company's words must
 * be there. The workflow uses --strict in every run that has those words, and in every run that can publish. Exit 2: the
 * scan did not run. It shows places and kinds, never the secret.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPrivateData, parseAllowed, parseWords, report } from '../checks/private-data-check.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
/** The scans that this one shares with the public tree. */
const CHECKS = join(HERE, '../checks');
const SETTINGS_FILE = 'image-settings.json';

class ScanError extends Error {}

const FORBIDDEN_NAMES = [
  // .env.schema is not one: packages/config's list of settings, with no value of a secret. The apps read it when they start.
  [/^\.env(?!\.schema$)(\..*)?$/, 'an env file'],
  [/^\.dev\.vars(\..*)?$/, 'an env file'],
  [/^\.git$/, 'a git folder'],
  [/^\.vercel$/, 'a hosting folder'],
  [/^(\.credentials\.json|\.claude\.json|\.netrc|\.git-credentials|\.pgpass|id_(rsa|ed25519|ecdsa))$/, 'a login file'],
  [/^agentd\.db(-.*)?$/, 'a database of the agent service'],
];
const FORBIDDEN_PATHS = [
  [/^(app\/)?company\/./, 'a company file'],
  [/(^|\/)_cacache\/./, "npm's cache, which can hold any package"],
  [/(^|\/)@anthropic-ai\/claude-(code|agent-sdk)[^/]*\/./, 'Claude Code or the Claude Agent SDK'],
  [/^(usr\/local\/bin|opt\/claude-code|root\/\.local\/bin|home\/[^/]+\/\.local\/bin)\/claude$/, 'Claude Code or the Claude Agent SDK'],
];
/** Forms that are a secret wherever they are. The scan of our own files knows many more. */
const KEY_FORMS = [
  // In JSON the key can follow the `n` of `\n`.
  [/(?:\b|\\[nrt])sk-ant-[\w-]{40,}/, 'a Claude key or token'],
  [/\bsk_[0-9a-f]{64}\b/, 'a Zernio key'],
  [/\bgh[pousr]_[A-Za-z0-9]{36}\b|\bgithub_pat_\w{60,}/, 'a GitHub token'],
  [/\bnpm_[A-Za-z0-9]{36}\b/, 'an npm token'],
  [/\bxox[abprs]-\d{8,}-[\w-]{20,}/, 'a Slack token'],
];

const digestPath = (layout, digest) => {
  if (!/^sha256:[0-9a-f]{64}$/.test(digest ?? '')) throw new ScanError(`${layout}: not a digest: ${digest}`);
  return join(layout, 'blobs', 'sha256', digest.slice(7));
};
const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new ScanError(`cannot read ${path}`);
  }
};

/** Every image manifest of the folder. An index can hold other indexes. */
function manifestsOf(layout) {
  const open = ({ digest }) => {
    const value = readJson(digestPath(layout, digest));
    return value.manifests ? value.manifests.flatMap(open) : [{ digest, ...value }];
  };
  return (readJson(join(layout, 'index.json')).manifests ?? []).flatMap(open);
}

function unpack(blob, mediaType, folder) {
  if (!/^application\/vnd\.(oci\.image\.layer\.v1\.tar|docker\.image\.rootfs\.diff\.tar)([.+]gzip)?$/.test(mediaType))
    throw new ScanError(`a layer of an unknown type: ${mediaType}`);
  const zip = /gzip$/.test(mediaType) ? ['-z'] : [];
  mkdirSync(folder);
  const run = (command, args) => {
    const { status, stderr, error } = spawnSync(command, args, { encoding: 'utf8' });
    if (status !== 0) throw new ScanError(`${command} could not unpack a layer: ${error?.message ?? stderr.slice(0, 500)}`);
  };
  run('tar', ['-x', ...zip, '-f', blob, '-C', folder, '--no-same-owner', '--no-same-permissions', '--delay-directory-restore']);
  // Some programs of the agent image are closed to everyone but root.
  run('chmod', ['-R', 'u+rwX', folder]);
}

/** Every entry below the folder, links and folders included. A link is not followed. */
function* entriesOf(folder, below = '') {
  for (const entry of readdirSync(join(folder, below), { withFileTypes: true })) {
    const path = below ? `${below}/${entry.name}` : entry.name;
    yield { path, entry };
    if (entry.isDirectory()) yield* entriesOf(folder, path);
  }
}

/** The public tree has neither this list nor the paths on it. */
function privatePaths() {
  const list = join(HERE, 'private-paths.txt');
  if (!existsSync(list)) return [];
  return readFileSync(list, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

/** What the place of a file says about it, or null. */
export function badPlace(path, privateOnes) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  for (const [form, what] of FORBIDDEN_NAMES) if (form.test(name)) return what;
  for (const [form, what] of FORBIDDEN_PATHS) if (form.test(path)) return what;
  const inApp = path.startsWith('app/') ? path.slice(4) : null;
  return inApp && privateOnes.some((one) => inApp === one || inApp.startsWith(`${one}/`)) ? 'a path of private-paths.txt' : null;
}

/** Which scan a file gets on top of the forms of keys: `own`, `built` or none. */
export function kindOf(path) {
  if (!path.startsWith('app/') || /(^|\/)node_modules\//.test(path)) return null;
  return /(^|\/)\.next\//.test(path) ? 'built' : 'own';
}

function copyTo(folder, path, from) {
  const to = join(folder, path);
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
}

/**
 * A built file with its long base64 runs decoded, such as the WebAssembly that a package puts in its code. The letters of
 * the code itself are random, so a short name can appear in them by chance. What they say is still looked at.
 */
export function withEncodedRead(bytes) {
  const text = bytes.toString('latin1');
  const read = text.replace(/[A-Za-z0-9+/]{1000,}={0,2}/g, (run) =>
    Buffer.from(run, 'base64')
      .toString('latin1')
      .replace(/[^\x20-\x7e]+/g, ' '),
  );
  return read === text ? bytes : Buffer.from(read, 'latin1');
}

function runSecretScan(folder) {
  const { status, stdout, stderr, error } = spawnSync(join(CHECKS, 'secret-scan'), [folder], { encoding: 'utf8', maxBuffer: 1 << 28 });
  // The exit code alone does not say it: a command of the script that fails also ends with 1. The last line counts the findings.
  const lines = (stdout ?? '').trim().split('\n');
  const total = /^Secret scan: (\d+) findings in [1-9]\d* files\.$/.exec(lines.pop())?.[1];
  if (error || total === undefined || status !== (total === '0' ? 0 : 1))
    throw new ScanError(`the secret scan did not run: ${error?.message ?? stderr}`);
  return lines;
}

function scanImage({ layout, work, words, allowed, canary }) {
  const privateOnes = privatePaths();
  const problems = [];
  const privateData = [];
  let files = 0;
  const manifests = manifestsOf(layout);
  if (manifests.length === 0) throw new ScanError(`${layout} has no image`);
  for (const [number, { digest, config, layers }] of manifests.entries()) {
    if (!config || !layers?.length) throw new ScanError(`${layout}: ${digest} is not an image`);
    const base = join(work, `${number}`);
    mkdirSync(base);

    const settings = join(base, 'settings');
    mkdirSync(settings);
    const text = JSON.stringify(readJson(digestPath(layout, config.digest)), null, 1);
    writeFileSync(join(settings, SETTINGS_FILE), text);
    if (canary && text.includes(canary)) problems.push(`settings: the canary`);
    for (const [form, what] of KEY_FORMS) if (form.test(text)) problems.push(`settings: ${what}`);
    for (const line of runSecretScan(settings)) problems.push(`settings: ${line}`);
    privateData.push(...findPrivateData({ folder: settings, words, allowed }));

    for (const [index, layer] of layers.entries()) {
      const place = `layer ${index + 1} of ${layers.length}`;
      const folder = join(base, `layer-${index}`);
      unpack(digestPath(layout, layer.digest), layer.mediaType, folder);
      const own = join(base, `own-${index}`);
      const built = join(base, `built-${index}`);
      for (const { path, entry } of entriesOf(folder)) {
        // A link holds nothing: the place it names is looked at by itself.
        const bad = entry.isSymbolicLink() ? null : badPlace(path, privateOnes);
        if (bad) problems.push(`${place}: ${path}: ${bad}`);
        if (!entry.isFile()) continue;
        files += 1;
        const bytes = readFileSync(join(folder, path));
        if (canary && bytes.includes(canary)) problems.push(`${place}: ${path}: the canary`);
        const content = bytes.toString('latin1');
        for (const [form, what] of KEY_FORMS) if (form.test(content)) problems.push(`${place}: ${path}: ${what}`);
        const kind = kindOf(path);
        if (kind) copyTo(kind === 'own' ? own : built, path.slice(4), join(folder, path));
        if (kind === 'built') writeFileSync(join(built, path.slice(4)), withEncodedRead(bytes));
      }
      if (existsSync(own)) {
        for (const line of runSecretScan(own)) problems.push(`${place}: ${line}`);
        privateData.push(...findPrivateData({ folder: own, words, allowed }));
      }
      if (existsSync(built)) {
        const companyWords = words.filter(({ secret }) => secret);
        // Maps of the source and other files that are not text are part of what Next builds.
        privateData.push(
          ...findPrivateData({ folder: built, words: companyWords, allowed }).filter(({ category }) => category !== 'unreadable'),
        );
      }
      rmSync(folder, { recursive: true, force: true });
    }
  }
  if (files === 0) throw new ScanError(`${layout} has no files`);
  return { problems, privateData, files };
}

function main(args) {
  const strict = args.includes('--strict');
  const layouts = args.filter((arg) => arg !== '--strict');
  if (layouts.length === 0 || layouts.some((layout) => layout.startsWith('-')))
    throw new ScanError('usage: image-scan.mjs [--strict] <folder of an OCI image>...');
  const list = (name) => readFileSync(join(CHECKS, name), 'utf8');
  const words = parseWords(list('private-words.txt'), { name: 'private-words.txt', secret: false });
  const company = process.env.MADISON_PRIVATE_WORDS;
  if (company) words.push(...parseWords(readFileSync(company, 'utf8'), { name: 'MADISON_PRIVATE_WORDS', secret: true }));
  else if (strict) throw new ScanError("--strict needs the company's words: set MADISON_PRIVATE_WORDS");
  const allowed = parseAllowed(list('private-data-allow.txt'), 'private-data-allow.txt');
  const canary = process.env.IMAGE_SCAN_CANARY;

  let failed = false;
  for (const layout of layouts) {
    const work = mkdtempSync(join(tmpdir(), 'image-scan-'));
    try {
      const { problems, privateData, files } = scanImage({ layout: resolve(layout), work, words, allowed, canary });
      console.log(`== ${layout}: ${files} files, ${problems.length} problems`);
      for (const problem of problems) console.log(`  ${problem}`);
      console.log(report(privateData));
      if (privateData.length > 0 && !strict) console.log('Private words only report without --strict.');
      if (problems.length > 0 || (strict && privateData.length > 0)) failed = true;
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`image-scan: ${error.message}`);
    process.exitCode = 2;
  }
}
