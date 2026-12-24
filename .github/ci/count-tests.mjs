// Runs the tests of an area of ci.yml, and counts them: `node .github/ci/count-tests.mjs <area> <command> [arguments]`.
//
// A job has only the files of its area (.github/ci/areas.mjs). A test that needs another file fails, or it skips itself. So more
// skipped tests than SKIPPED allows is red, and so is a run with no test. The last line says the numbers. `scripts/release/launch`
// compares them with a run that has every file: a test that is not even made without its file shows there.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AREAS } from './areas.mjs';

/** The tests that skip themselves on GitHub's Linux, by area. An area that is not here has none. */
export const SKIPPED = { server: 3 };

/** How many tests ran, and how many were skipped, from the last lines of node --test and of vitest. */
export function testsIn(output) {
  const text = output.replace(/\u001b\[[0-9;]*m/g, '');
  const vitest = (text.match(/^ +Tests .*\)$/gm) ?? []).join('\n');
  const sum = (from, pattern) => [...from.matchAll(pattern)].reduce((total, match) => total + Number(match[1]), 0);
  const skipped = sum(text, /^ℹ (?:skipped|todo) (\d+)$/gm) + sum(vitest, /(\d+) (?:skipped|todo)/g);
  return { ran: sum(text, /^ℹ tests (\d+)$/gm) + sum(vitest, /\((\d+)\)$/gm) - skipped, skipped };
}

/** What is wrong with the numbers of an area, or null. */
export function wrongWith(area, { ran, skipped }) {
  const allowed = SKIPPED[area] ?? 0;
  if (!(ran > 0)) return `${area} ran no test`;
  if (skipped > allowed)
    return `${area} skipped ${skipped} tests, and ${allowed} may skip. A test that misses a file here needs it in the list of ${area} in .github/ci/areas.mjs`;
  return null;
}

async function main([area, command, ...args]) {
  if (!(area in AREAS) || !command) throw new Error('usage: node .github/ci/count-tests.mjs <area> <command> [arguments]');
  const child = spawn(command, args, { stdio: ['inherit', 'pipe', 'pipe'] });
  const said = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) {
    child[name].setEncoding('utf8').on('data', (text) => {
      said[name] += text;
      process[name].write(text);
    });
  }
  const code = await new Promise((done, fail) => child.on('error', fail).on('close', (status) => done(status ?? 1)));
  const tests = testsIn(`${said.stdout}\n${said.stderr}`);
  console.log(`area ${area}: ${tests.ran} tests ran, ${tests.skipped} skipped`);
  if (code !== 0) return code;
  const wrong = wrongWith(area, tests);
  if (wrong) console.log(`::error::${wrong}`);
  return wrong ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
