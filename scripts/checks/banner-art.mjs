#!/usr/bin/env node
// Makes the block art of the MADISON wordmark that scripts/setup prints as its title, with two outside tools:
//   resvg 0.51.0 (https://github.com/linebender/resvg) draws apps/web/public/brand/madison-wordmark.svg as a PNG on white,
//   chafa 1.18.3 (https://hpjansson.org/chafa/) turns the PNG into block characters (the Unicode block elements, U+2580 to U+259F).
// This script does not draw anything itself: the art is what the tools give, the brand file is not changed, and nothing in the
// art is edited by hand. For the two smaller sizes resvg first thins the ink of the whole wordmark (an SVG erode filter around a
// copy of the brand file's paths), so that the eyes and ears of the cat stay open when chafa makes them a few cells big. The art has no colour code: scripts/setup prints it in the foreground colour of the terminal.
// scripts/setup does not need the tools: it prints the lines that this script wrote into it.
//
//   node scripts/checks/banner-art.mjs                    prints the three sizes
//   node scripts/checks/banner-art.mjs --write            puts them in scripts/setup, between the banner-art:begin and banner-art:end lines
//   node scripts/checks/banner-art.mjs --check            exits 1 when scripts/setup does not hold what the tools make of the wordmark,
//                                                  and 3 when the tools are not there (scripts/setup.test.mjs then skips its test)
//   node scripts/checks/banner-art.mjs --get-tools DIR    downloads both tools into DIR (Linux x86_64 only), checks their sha256, and
//                                                  prints RESVG=... and CHAFA=... lines (setup.yml adds them to its environment)
//
// The tools are found in the environment variables RESVG and CHAFA, else as resvg and chafa in PATH. Another version stops the
// script: another version can give other art. On a Mac: brew install resvg chafa, and check that the versions are the ones below.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const SVG = join(ROOT, 'apps/web/public/brand/madison-wordmark.svg');
const SETUP = join(ROOT, 'scripts/setup');

/**
 * The art for a terminal of 80 columns or more, of 60 to 79, and of 36 to 59.
 * erode: how much resvg thins the ink before chafa, in units of the SVG (its viewBox is 809 x 91). 0 is the wordmark as it is.
 * rows: the rows of the art; without it, chafa takes the rows that keep the shape of the wordmark (5 rows at 78 columns, 2 at 34).
 * The small art has 3 rows, a little taller than the wordmark: in 2 rows the cat is less than a cell high and shows no eyes.
 * The values were picked by eye in a terminal, so that the cat shows both ears and both eyes at each size.
 */
const SIZES = [
  { name: 'wide', cols: 78, erode: 0 },
  { name: 'medium', cols: 58, erode: 1.5 },
  { name: 'small', cols: 34, erode: 2.5, rows: 3 },
];
/** The width of the PNG in pixels: far more than chafa needs, so that the PNG adds no steps of its own. */
const RASTER_WIDTH = 2400;
/**
 * The options of chafa. block+space: the block elements only (halves, quadrants, eighths), which every terminal font has.
 * --invert: the PNG is dark ink on white, and the ink is to be the foreground. --work 9: the best match of each cell.
 * --font-ratio 1/2: a cell is twice as high as it is wide. --polite on and --animate off: no terminal codes in the output.
 */
const CHAFA_OPTIONS = [
  '--format',
  'symbols',
  '--colors',
  'none',
  '--symbols',
  'block+space',
  '--invert',
  '--work',
  '9',
  '--font-ratio',
  '1/2',
  '--polite',
  'on',
  '--animate',
  'off',
];
/** The tools, pinned. The archives are the release files for Linux x86_64; their sha256 is checked before they are unpacked. */
const TOOLS = {
  resvg: {
    version: '0.51.0',
    versionOf: (out) => out.trim(),
    url: 'https://github.com/linebender/resvg/releases/download/v0.51.0/resvg-linux-x86_64.tar.gz',
    // The digest that the GitHub release page shows for this file.
    sha256: 'e2a3e1fd663fe4d1bb9569b8080dd86115194a47cdf3462c98bdcb2f1c453bb8',
    binary: 'resvg',
  },
  chafa: {
    version: '1.18.3',
    versionOf: (out) => out.match(/^Chafa version (\S+)/)?.[1],
    url: 'https://hpjansson.org/chafa/releases/static/chafa-1.18.3-1-x86_64-linux-gnu.tar.gz',
    // The file is signed by its author (OpenPGP key C01EDE5BB0D91E26D003662EC76BB9FEEAD12EA7, the .asc next to it); this is the
    // sha256 of the file that matched that signature.
    sha256: '36b48db32ad54dcd2c54ae8876caad2dfc24873e590de71027060fdb4f452b46',
    binary: 'chafa-1.18.3-1-x86_64-linux-gnu/chafa',
  },
};

class MissingTool extends Error {}

/** The command of a tool, after a check of its version. */
function tool(name) {
  const { version, versionOf } = TOOLS[name];
  const command = process.env[name.toUpperCase()] || name;
  const run = spawnSync(command, ['--version'], { encoding: 'utf8' });
  if (run.error || run.status !== 0) {
    throw new MissingTool(
      `banner-art: ${name} ${version} is not installed. Set ${name.toUpperCase()}, or run: node scripts/checks/banner-art.mjs --get-tools DIR`,
    );
  }
  const found = versionOf(run.stdout);
  if (found !== version) {
    throw new MissingTool(`banner-art: ${command} is not ${name} ${version}; --version says: ${run.stdout.trim().split('\n')[0]}`);
  }
  return command;
}

/** Runs a tool and returns its output; a failure stops the script. */
function run(command, args) {
  const done = spawnSync(command, args, { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C.UTF-8' } });
  if (done.error || done.status !== 0) {
    throw new Error(`banner-art: ${command} ${args.join(' ')} failed: ${done.error?.message ?? done.stderr}`);
  }
  return done.stdout;
}

/** The brand SVG with its content in an SVG erode filter of the given radius (in SVG units); the SVG as it is for 0. */
function eroded(svg, radius) {
  if (!radius) return svg;
  const open = svg.match(/<svg\b[^>]*>/);
  const close = svg.lastIndexOf('</svg>');
  if (!open || close < 0) throw new Error('banner-art: the wordmark is not an <svg> element');
  const at = open.index + open[0].length;
  const filter = `<filter id="banner-art-erode" x="-5%" y="-5%" width="110%" height="110%"><feMorphology operator="erode" radius="${radius}"/></filter>`;
  return `${svg.slice(0, at)}${filter}<g filter="url(#banner-art-erode)">${svg.slice(at, close)}</g>${svg.slice(close)}`;
}

/** The art of every size, from the wordmark: the lines of each size, with no space at the end of a line. */
function makeArt() {
  const resvg = tool('resvg');
  const chafa = tool('chafa');
  const dir = mkdtempSync(join(tmpdir(), 'banner-art-'));
  try {
    const brand = readFileSync(SVG, 'utf8');
    return SIZES.map((size) => {
      const svg = join(dir, `${size.name}.svg`);
      const png = join(dir, `${size.name}.png`);
      writeFileSync(svg, eroded(brand, size.erode));
      run(resvg, ['--width', String(RASTER_WIDTH), '--background', 'white', svg, png]);
      const fit = size.rows ? ['--size', `${size.cols}x${size.rows}`, '--stretch'] : ['--size', `${size.cols}x`];
      const lines = run(chafa, [...CHAFA_OPTIONS, ...fit, png])
        .replace(/\n$/, '')
        .split('\n')
        .map((line) => line.replace(/ +$/, ''));
      if (lines.some((line) => [...line].length > size.cols || !/^[\u2580-\u259f ]+$/.test(line))) {
        throw new Error(`banner-art: chafa gave other characters than block elements, or a line wider than ${size.cols}`);
      }
      return { size, lines };
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The bash function for one size, as it stands in scripts/setup. */
function bashBlock({ name }, lines) {
  return [
    `# banner-art:begin ${name} (scripts/checks/banner-art.mjs makes these lines from the wordmark: do not edit them)`,
    `banner_art_${name}() {`,
    '  local line',
    "  while IFS= read -r line; do printf '%s\\n' \"${line}\"; done << 'ART'",
    ...lines,
    'ART',
    '}',
    `# banner-art:end ${name}`,
  ].join('\n');
}

/** scripts/setup with the art in it. */
function withArt(setup, art) {
  let text = setup;
  for (const { size, lines } of art) {
    const block = new RegExp(`# banner-art:begin ${size.name}[^\\n]*\\n[\\s\\S]*?# banner-art:end ${size.name}`);
    if (!block.test(text))
      throw new Error(`banner-art: scripts/setup has no banner-art:begin ${size.name} and banner-art:end ${size.name} lines`);
    text = text.replace(block, () => bashBlock(size, lines));
  }
  return text;
}

/** The response of url; a network error or an HTTP error is tried again, three tries in all, 5 seconds apart. */
async function download(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
      if (attempt >= 3) throw new Error(`banner-art: ${url} gave HTTP ${response.status}`);
    } catch (error) {
      if (attempt >= 3) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
}

/** Downloads both tools into dir, checks their sha256 and unpacks them. Returns the lines RESVG=... and CHAFA=.... */
async function getTools(dir) {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw new Error('banner-art: --get-tools is for Linux x86_64 only. Install resvg and chafa yourself, and set RESVG and CHAFA.');
  }
  mkdirSync(dir, { recursive: true });
  const lines = [];
  for (const [name, { url, sha256, binary }] of Object.entries(TOOLS)) {
    const response = await download(url);
    const bytes = Buffer.from(await response.arrayBuffer());
    const sum = createHash('sha256').update(bytes).digest('hex');
    if (sum !== sha256) throw new Error(`banner-art: ${url} has the sha256 ${sum}, not ${sha256}`);
    const archive = join(dir, `${name}.tar.gz`);
    writeFileSync(archive, bytes);
    const target = join(dir, name);
    mkdirSync(target, { recursive: true });
    run('tar', ['-xzf', archive, '-C', target]);
    lines.push(`${name.toUpperCase()}=${join(target, binary)}`);
  }
  return lines;
}

if (realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [mode, dir] = process.argv.slice(2);
  try {
    if (mode === '--get-tools' && dir) {
      console.log((await getTools(dir)).join('\n'));
    } else if (mode === '--write' || mode === '--check') {
      const setup = readFileSync(SETUP, 'utf8');
      const made = withArt(setup, makeArt());
      if (mode === '--check') {
        if (made !== setup) {
          console.error(
            'banner-art: scripts/setup is not what the tools make of the wordmark. Run: node scripts/checks/banner-art.mjs --write',
          );
          process.exit(1);
        }
      } else if (made !== setup) {
        writeFileSync(SETUP, made);
      }
    } else if (mode === undefined) {
      for (const { size, lines } of makeArt())
        console.log(`${size.name} (${size.cols} columns, ${lines.length} rows)\n${lines.join('\n')}\n`);
    } else {
      console.error('use: node scripts/checks/banner-art.mjs [--write | --check | --get-tools DIR]');
      process.exit(2);
    }
  } catch (error) {
    console.error(error.message);
    process.exit(error instanceof MissingTool ? 3 : 1);
  }
}
