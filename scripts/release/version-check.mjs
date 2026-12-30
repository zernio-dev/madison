// The one check of the number of a release and of its notes. Usage: node scripts/release/version-check.mjs [number or tag]
// It prints the version of this checkout. When a place names another number, or the notes do not have the form of
// docs/releases/template.md, it prints each problem and exits 1. ci.yml runs it on every push; release.yml and publish-cli.yml run it
// before they make something. docs/operations/release.md says how the number is chosen.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const NUMBER = String.raw`\d+\.\d+\.\d+`;
const CLIENT = new RegExp(`madison-agentd/(${NUMBER})`, 'g');
// Each place that must name the version of compose.yaml, and how often at least.
const PLACES = [
  ['apps/server/package.json', /^  "version": "([^"]*)"/gm, 1],
  ['apps/server/src/guard.ts', CLIENT, 1],
  ['packages/core/madison/version.ts', new RegExp(`MADISON_VERSION = '(${NUMBER})'`, 'g'), 1],
  ['apps/server/test/agent-user.test.ts', CLIENT, 1],
  ['apps/server/test/shell-folders.test.ts', CLIENT, 1],
  // Every tag that the README names.
  ['README.md', new RegExp(String.raw`\bv(${NUMBER})\b`, 'g'), 1],
  // The commands of the install and of the update. The way back has an older number on purpose.
  ['docs/user/self-hosting.md', new RegExp(String.raw`(?:--branch|git checkout) v(${NUMBER})\b`, 'g'), 4],
];
const MAX_HIGHLIGHTS = 7;
const MAX_PICTURE = 400 * 1024;
// The public pull requests whose author the notes may name, each as "<login> <number>". Only in the words of CREDIT.
const CREDITS = new Set(['Jotis86 4', 'Jotis86 6', 'Jotis86 9', 'Jotis86 11', 'Jotis86 13']);
const CREDIT = /\bby @([\w-]+) in https:\/\/github\.com\/zernio-dev\/madison\/pull\/(\d+)(?![\w/#?-])/g;

/** The problems of the notes of `version`: none when they have the form of docs/releases/template.md. */
export function notesProblems(root, version) {
  const file = `docs/releases/v${version}.md`;
  if (!existsSync(join(root, file))) return [`${file} is missing: the release has no notes`];
  const text = readFileSync(join(root, file), 'utf8');
  const problems = [];
  const bad = (what) => problems.push(`${file}: ${what}`);

  // The example lines of the template: each one that is still there was not written.
  const template = readFileSync(join(root, 'docs/releases/template.md'), 'utf8').replaceAll('X.Y.Z', version);
  const examples = new Set(template.split('\n').filter((line) => /^(?:- | {2}!\[|\*\*You must)/.test(line)));
  for (const line of text.split('\n')) if (examples.has(line)) bad(`this line is still the one of the template: "${line}"`);

  const parts =
    /^(?<first>[^\n]*)\n\n(?<highlights>[^]*?)\n\n(?:(?<plus>Plus [^\n]*)\n\n)?## How to update\n\n(?<update>[^]*?)\n\n<details>\n<summary>Full changelog<\/summary>\n\n(?<list>[^]*?)\n\n<\/details>\n$/.exec(
      text,
    )?.groups;
  if (!parts) {
    bad(
      'the parts must be, in this order: the first line, the highlights, "Plus N more ...", "## How to update", and a closed <details> "Full changelog" at the end (docs/releases/template.md)',
    );
    return problems;
  }

  const changes = parts.list.split('\n');
  for (const line of changes) if (!/^- \S/.test(line)) bad(`the full changelog has a line that is not one change: "${line}"`);
  if (new Set(changes).size !== changes.length) bad('the full changelog has a line twice');
  const total = changes.length;
  const first = `**v${version}** · ${total} ${total === 1 ? 'change' : 'changes'}`;
  if (parts.first !== first) bad(`the full changelog has ${total} lines, so the first line must be "${first}", not "${parts.first}"`);

  let highlights = 0;
  for (const line of parts.highlights.split('\n')) {
    if (/^- \*\*[^*]+\.\*\* \S/.test(line)) highlights++;
    else if (line !== '' && !(highlights > 0 && /^ {2}!\[[^\]]*\]\([^)]*\)$/.test(line)))
      bad(`a highlight is one line, "- **Short name.** What a person can do now.", and its picture is the next line: "${line}"`);
  }
  if (highlights === 0 || highlights > MAX_HIGHLIGHTS) bad(`there must be 1 to ${MAX_HIGHLIGHTS} highlights, not ${highlights}`);
  const more = total - highlights;
  if (more < 0) bad(`there are ${highlights} highlights and only ${total} changes: each highlight is a change of the full changelog too`);
  const plus = more > 0 ? `Plus ${more} more ${more === 1 ? 'fix or improvement' : 'fixes and improvements'}.` : undefined;
  if (more >= 0 && parts.plus !== plus)
    bad(plus ? `after the highlights there must be "${plus}"` : 'every change is a highlight, so the line "Plus ..." goes');

  if (!parts.update.includes('npx @zernio/madison@latest update'))
    bad('"How to update" must have the command npx @zernio/madison@latest update');

  const pictures = `https://raw.githubusercontent.com/zernio-dev/madison/v${version}/docs/releases/images/v${version}/`;
  for (const [, alt, address] of text.matchAll(/!\[([^\]]*)\]\(([^)]*)\)/g)) {
    const name = address.startsWith(pictures) ? address.slice(pictures.length) : '';
    if (!/^[\w-]+\.(?:png|webp)$/.test(name)) {
      bad(`a picture needs the full address of the tag, ${pictures}<name>.png, not ${address}`);
      continue;
    }
    const picture = `docs/releases/images/v${version}/${name}`;
    if (!alt.trim()) bad(`the picture ${name} has no text for a person who cannot see it`);
    if (!existsSync(join(root, picture))) bad(`${picture} is missing`);
    else if (statSync(join(root, picture)).size > MAX_PICTURE) bad(`${picture} is over ${MAX_PICTURE / 1024} kB`);
  }
  for (const [address, tag] of text.matchAll(/https:\/\/[^\s)]*\/v(\d+\.\d+\.\d+)[^\s)]*/g))
    if (tag !== version) bad(`${address} is a link to another version`);
  // Of zernio-dev, public notes name the public repository and its two images only.
  for (const [word] of text.matchAll(/\bzernio-dev\/(?!madison(?:-web|-agent)?(?![\w-]|\.(?!git\b)\w))[\w.-]+/g))
    bad(`"${word}" does not go in public notes`);
  const plain = text.replace(CREDIT, (words, login, number) => (CREDITS.has(`${login} ${number}`) ? '' : words));
  for (const [word] of plain.matchAll(/\bZERNIO-\d+|\bCVE-\d+-\d+|(?<![\w/])@(?!zernio\/madison\b)[\w-]+|<!--/g))
    bad(`"${word}" does not go in public notes`);
  return problems;
}

/** The version of a checkout, and every place that does not agree with it. `wanted`: the number or the tag that starts the release. */
export function check(root, wanted = '') {
  const read = (file) => (existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : '');
  const found = [...read('compose.yaml').matchAll(/MADISON_VERSION:-([^}]*)\}/g)].map((match) => match[1]);
  const [version] = found;
  if (!new RegExp(`^${NUMBER}$`).test(version ?? '') || found.some((other) => other !== version))
    return { version, problems: [`compose.yaml must have one version such as 0.1.0, not: ${[...new Set(found)].join(', ') || 'none'}`] };
  const problems = [];
  for (const [image] of read('compose.yaml').matchAll(/ghcr\.io\/zernio-dev\/madison-(?:web|agent)\b(?!:\$\{MADISON_VERSION:-)\S*/g))
    problems.push(`compose.yaml has the image ${image}, which does not follow MADISON_VERSION`);
  if (wanted && wanted.replace(/^v/, '') !== version) problems.push(`the release is ${wanted}, and compose.yaml starts ${version}`);
  for (const [file, pattern, least] of PLACES) {
    const numbers = [...read(file).matchAll(pattern)].map((match) => match[1]);
    if (numbers.length < least) problems.push(`${file} must name the version ${least} times or more, and names it ${numbers.length} times`);
    for (const other of new Set(numbers)) if (other !== version) problems.push(`${file} has ${other}, and compose.yaml starts ${version}`);
  }
  return { version, problems: [...problems, ...notesProblems(root, version)] };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { version, problems } = check(join(import.meta.dirname, '../..'), process.argv[2]);
  for (const problem of problems) console.error(`${process.env.GITHUB_ACTIONS ? '::error::' : ''}${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(version);
}
