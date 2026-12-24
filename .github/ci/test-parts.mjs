// Runs one part of the tests of an area, so that the parts run at the same time on machines of their own:
//   node .github/ci/test-parts.mjs <area> <part> <command> [arguments]     the command gets --shard=<part>/<parts>, and vitest takes its files
//   node .github/ci/test-parts.mjs --sum <area>                            PARTS has what each part said: the outputs of its job, as JSON
//
// A part says how many tests ran in how many of the test files. The sum is red when a part is missing or ran no test, and when the parts
// together did not run each file once. Its last line has the form of count-tests.mjs: `scripts/release/launch` reads it.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { testsIn, wrongWith } from './count-tests.mjs';

/** The areas whose tests run in parts: how many parts, and the folder of the test files. ci.yml has the same number of parts. */
export const TEST_PARTS = { web: { parts: 3, folder: 'apps/web/' } };

const numbersOf = (area) => Array.from({ length: TEST_PARTS[area].parts }, (_, index) => index + 1);

/** The names of the jobs that the parts of an area have on GitHub: `web (1)`. */
export const jobsOfParts = (area) => numbersOf(area).map((part) => `${area} (${part})`);

/** What a part says in its last line, or null. */
export function partIn(output) {
  const match = /^part (\d+) of ([a-z-]+): (\d+) tests ran, (\d+) skipped, in (\d+) of (\d+) files$/m.exec(output);
  if (!match) return null;
  const [part, ran, skipped, files, all] = [1, 3, 4, 5, 6].map((index) => Number(match[index]));
  return { area: match[2], part, ran, skipped, files, all };
}

const lineOf = ({ area, part, ran, skipped, files, all }) =>
  `part ${part} of ${area}: ${ran} tests ran, ${skipped} skipped, in ${files} of ${all} files`;

/** The parts of an area together: the last line, and what is wrong. `found` has what partIn read of each part. */
export function sumOf(area, found) {
  const parts = found.filter((part) => part?.area === area);
  const problems = [];
  for (const number of numbersOf(area)) {
    const own = parts.filter(({ part }) => part === number);
    if (own.length !== 1) problems.push(`part ${number} of ${area} ${own.length === 0 ? 'did not run' : `ran ${own.length} times`}`);
    else if (!(own[0].ran > 0)) problems.push(`part ${number} of ${area} ran no test`);
  }
  const sum = (key) => parts.reduce((total, part) => total + part[key], 0);
  const [ran, skipped, files] = [sum('ran'), sum('skipped'), sum('files')];
  // Each part counted the files of the area itself: they are the same commit, so they say the same number.
  for (const all of new Set(parts.map((part) => part.all)))
    if (files !== all) problems.push(`the parts of ${area} ran ${files} test files, and there are ${all}`);
  const wrong = wrongWith(area, { ran, skipped });
  if (wrong) problems.push(wrong);
  return { line: `area ${area}: ${ran} tests ran, ${skipped} skipped`, problems };
}

const filesIn = (output) =>
  [...output.replace(/\u001b\[[0-9;]*m/g, '').matchAll(/^ +Test Files .*\((\d+)\)$/gm)].reduce(
    (total, match) => total + Number(match[1]),
    0,
  );

const testFiles = (folder) =>
  execFileSync('git', ['ls-files', '-z', '--', folder], { encoding: 'utf8' })
    .split('\0')
    .filter((file) => /\.test\.tsx?$/.test(file)).length;

async function runPart([area, number, command, ...args]) {
  const part = Number(number);
  if (!(area in TEST_PARTS) || !numbersOf(area).includes(part) || !command)
    throw new Error('usage: node .github/ci/test-parts.mjs <area> <part> <command> [arguments] | --sum <area>');
  const { parts, folder } = TEST_PARTS[area];
  const child = spawn(command, [...args, `--shard=${part}/${parts}`], { stdio: ['inherit', 'pipe', 'pipe'] });
  const said = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) {
    child[name].setEncoding('utf8').on('data', (text) => {
      said[name] += text;
      process[name].write(text);
    });
  }
  const code = await new Promise((done, fail) => child.on('error', fail).on('close', (status) => done(status ?? 1)));
  const output = `${said.stdout}\n${said.stderr}`;
  const tests = testsIn(output);
  const line = lineOf({ area, part, ...tests, files: filesIn(output), all: testFiles(folder) });
  console.log(line);
  if (code !== 0) return code;
  const wrong = wrongWith(area, tests);
  if (wrong) {
    console.log(`::error::${wrong}`);
    return 1;
  }
  // Only a green part says its line to the last job.
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `part-${part}=${line}\n`);
  return 0;
}

function sumParts([area]) {
  if (!(area in TEST_PARTS)) throw new Error('usage: PARTS=<json> node .github/ci/test-parts.mjs --sum <area>');
  const said = Object.values(JSON.parse(process.env.PARTS || '{}'));
  for (const line of said) console.log(line);
  const { line, problems } = sumOf(area, said.map(partIn));
  for (const problem of problems) console.log(`::error::${problem}`);
  if (problems.length > 0) return 1;
  console.log(line);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [first, ...rest] = process.argv.slice(2);
  process.exitCode = first === '--sum' ? sumParts(rest) : await runPart([first, ...rest]);
}
