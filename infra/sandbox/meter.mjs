/**
 * Runs one command in the sandbox and measures it. The image keeps it as a
 * tool for a person who debugs a sandbox. Nothing in the product runs it.
 *
 *   node meter.mjs [--timeout <ms>] [--interval <ms>] -- <command> [args...]
 *
 * It prints one JSON line when the command ends:
 *   exitCode, signal, timedOut, durationMs,
 *   memTotalMiB          what the sandbox has (MemTotal of /proc/meminfo),
 *   baseUsedMiB          memory in use before the command (MemTotal - MemAvailable),
 *   peakUsedMiB          the highest memory in use while it ran, for the whole sandbox,
 *   peakTreeRssMiB       the highest sum of resident memory of the command and every process it started,
 *   lowestAvailableMiB   the lowest MemAvailable seen,
 *   stdout, stderr       the end of each (at most 256 KiB and 16 KiB).
 * The command's output is kept, not passed on, so the one JSON line is all that the caller reads.
 */
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const STDOUT_KEEP = 256 * 1024;
const STDERR_KEEP = 16 * 1024;
const MiB = 1024 * 1024;

/** @param {string[]} argv */
export function parseArgs(argv) {
  const opts = { timeoutMs: 600_000, intervalMs: 200, command: /** @type {string[]} */ ([]) };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      opts.command = argv.slice(i + 1);
      break;
    }
    const value = Number(argv[i + 1]);
    if (arg === '--timeout' && Number.isInteger(value) && value > 0) opts.timeoutMs = value;
    else if (arg === '--interval' && Number.isInteger(value) && value >= 50) opts.intervalMs = value;
    else throw new Error(`meter: unknown or bad option ${arg}`);
    i += 1;
  }
  if (opts.command.length === 0) throw new Error('usage: node meter.mjs [--timeout <ms>] [--interval <ms>] -- <command> [args...]');
  return opts;
}

/** MemTotal and MemAvailable of a /proc/meminfo text, in bytes. */
export function parseMeminfo(text) {
  const kib = (name) => {
    const match = new RegExp(`^${name}:\\s+(\\d+) kB`, 'm').exec(text);
    return match ? Number(match[1]) * 1024 : null;
  };
  return { total: kib('MemTotal'), available: kib('MemAvailable') };
}

/** The parent pid of a /proc/<pid>/stat text (the name in parentheses can hold spaces and parentheses). */
export function parentOf(statText) {
  const rest = statText.slice(statText.lastIndexOf(')') + 2).split(' ');
  return Number(rest[1]);
}

/** VmRSS of a /proc/<pid>/status text, in bytes (0 for a process without one, such as a zombie). */
export function rssOf(statusText) {
  const match = /^VmRSS:\s+(\d+) kB/m.exec(statusText);
  return match ? Number(match[1]) * 1024 : 0;
}

/** The pids of `root` and all its descendants, from a map pid -> parent pid. */
export function treeOf(root, parents) {
  const children = new Map();
  for (const [pid, parent] of parents) {
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(pid);
  }
  const seen = new Set([root]);
  const todo = [root];
  while (todo.length > 0) {
    for (const child of children.get(todo.pop()) ?? []) {
      if (!seen.has(child)) {
        seen.add(child);
        todo.push(child);
      }
    }
  }
  return seen;
}

const read = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
};

function treeRss(root) {
  const parents = new Map();
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    const stat = read(`/proc/${name}/stat`);
    if (stat) parents.set(Number(name), parentOf(stat));
  }
  let sum = 0;
  for (const pid of treeOf(root, parents)) sum += rssOf(read(`/proc/${pid}/status`) ?? '');
  return sum;
}

/** Keeps the last `limit` bytes of a stream. */
function tail(limit) {
  let chunks = [];
  let size = 0;
  return {
    push(chunk) {
      chunks.push(chunk);
      size += chunk.length;
      while (size - chunks[0].length >= limit) size -= chunks.shift().length;
    },
    text() {
      const all = Buffer.concat(chunks);
      return all.subarray(Math.max(0, all.length - limit)).toString('utf8');
    },
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const mem = () => parseMeminfo(read('/proc/meminfo') ?? '');
  const first = mem();
  const result = {
    exitCode: /** @type {number|null} */ (null),
    signal: /** @type {string|null} */ (null),
    timedOut: false,
    durationMs: 0,
    memTotalMiB: first.total === null ? null : Math.round(first.total / MiB),
    baseUsedMiB: first.total === null || first.available === null ? null : Math.round((first.total - first.available) / MiB),
    peakUsedMiB: 0,
    peakTreeRssMiB: 0,
    lowestAvailableMiB: first.available === null ? null : Math.round(first.available / MiB),
    stdout: '',
    stderr: '',
  };
  const out = tail(STDOUT_KEEP);
  const err = tail(STDERR_KEEP);
  const started = Date.now();
  // detached: its own process group, so a timeout stops every process it started.
  const child = spawn(opts.command[0], opts.command.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  child.stdout.on('data', (chunk) => out.push(chunk));
  child.stderr.on('data', (chunk) => err.push(chunk));
  const sample = () => {
    const now = mem();
    if (now.total !== null && now.available !== null) {
      result.peakUsedMiB = Math.max(result.peakUsedMiB, Math.round((now.total - now.available) / MiB));
      result.lowestAvailableMiB = Math.min(result.lowestAvailableMiB ?? Infinity, Math.round(now.available / MiB));
    }
    if (child.pid) result.peakTreeRssMiB = Math.max(result.peakTreeRssMiB, Math.round(treeRss(child.pid) / MiB));
  };
  sample();
  const sampler = setInterval(sample, opts.intervalMs);
  const timer = setTimeout(() => {
    result.timedOut = true;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // It has ended already.
    }
  }, opts.timeoutMs);
  await new Promise((resolve) => {
    child.on('error', (error) => {
      err.push(Buffer.from(`meter: ${error.message}\n`));
      resolve();
    });
    child.on('close', (code, signal) => {
      result.exitCode = code;
      result.signal = signal;
      resolve();
    });
  });
  clearInterval(sampler);
  clearTimeout(timer);
  result.durationMs = Date.now() - started;
  result.stdout = out.text();
  result.stderr = err.text();
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stdout.write(`${JSON.stringify({ exitCode: null, error: String(error?.message ?? error) })}\n`);
    process.exitCode = 2;
  });
}
