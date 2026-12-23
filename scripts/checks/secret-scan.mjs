/**
 * The second half of scripts/checks/secret-scan: runs gitleaks on a copy of the folder.
 *
 *   node scripts/checks/secret-scan.mjs <gitleaks> <allow list> <folder>
 *
 * gitleaks skips files by their name (lock files, pictures, node_modules, its own settings) and says nothing. It also
 * passes over files that are not plain text. So it gets a copy in which every file is plain text with a neutral name:
 * `web/a.svg` is `0:web:a.svg.txt`. A file whose text cannot be read is a
 * finding, unless it is a picture, a font or a video: of those the plain text is scanned.
 *
 * gitleaks also skips a file whose first bytes look like a PDF or an archive, so each copy starts with a line of plain
 * text. It reads a long file in parts and can cut a key in two, so a long file becomes several copies that overlap.
 * OWN_RULES finds the keys of this product that gitleaks has no rule for.
 *
 * Exit 0: nothing found. 1: a finding. 2: the scan did not run.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, relative, resolve, sep } from 'node:path';

const MEDIA = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.woff', '.woff2', '.ttf', '.otf', '.mp4', '.webm']);

/** gitleaks has rules for these kinds of file only, so they keep the end of their name. */
const KEEPS_ITS_END = /\.(?:php|tf|hcl|ya?ml)$|nuget\.config$/i;
/** The names that gitleaks skips wherever they are in the path. The other skips need a `/`, the start or the end of it. */
const SKIPPED_ANYWHERE = /(gitleaks|verification-metadata|Database).(toml|xml|refactorlog)/g;
const neutralName = (path) => `:${path.replaceAll('/', ':').replace(SKIPPED_ANYWHERE, '$1_$2')}${KEEPS_ITS_END.test(path) ? '' : '.txt'}`;

/** The first line of each copy. */
const FIRST_LINE = 'first line of plain text\n';
/** In characters. gitleaks cuts near 125,000 bytes, and a character can take 3. */
const PART = 40_000;
const OVERLAP = 10_000;

/** A long text in overlapping parts, each with the number of lines before it. */
function partsOf(text) {
  const parts = [];
  for (let start = 0, linesBefore = 0; ; start += PART - OVERLAP) {
    parts.push({ text: text.slice(start, start + PART), linesBefore });
    if (start + PART >= text.length) return parts;
    linesBefore += text.slice(start, start + PART - OVERLAP).split('\n').length - 1;
  }
}

/** What stands for a password in an example: ${NAME}, $NAME, <name>, {{ name }}, {name}, [name], %s or ***. */
const PLACEHOLDER = /^(?:\$\{[^}]*\}|\$(?:[A-Z_]+|[a-z_]+)|<[^>]*>|\{\{.*\}\}|\{\w+\}|\[[^\]]*\]|%s|%\(\w+\)s|\*+)$/;

/** No rule asks for the edge of a word in front: in JSON the key can follow the `n` of `\\n`. */
const OWN_RULES = [
  // Every kind of Anthropic key or token: gitleaks knows sk-ant-api03-... and sk-ant-admin01-... only, and there are others.
  { rule: 'claude-token', pattern: /sk-ant-[\w-]{24,}/g },
  { rule: 'zernio-key', pattern: /sk_[0-9a-f]{64}(?![0-9a-f])/g },
  // Not a local example: those have a short password, the user's name again, or a placeholder.
  {
    rule: 'database-password',
    pattern: /(?:postgres(?:ql)?|mysql2?|mariadb|mongodb|rediss?|amqps?)(?:\+\w+)?:\/\/([^\s:/@"`]*):([^\s@"`]{8,})@/gi,
    real: ([, user, password]) => password !== user && !PLACEHOLDER.test(password),
  },
];

function ownFindings(path, text) {
  return OWN_RULES.flatMap(({ rule, pattern, real = () => true }) =>
    [...text.matchAll(pattern)]
      .filter(real)
      .map((match) => ({ path, line: text.slice(0, match.index).split('\n').length, rule, secret: match[0] })),
  );
}

function everyFile(folder, root = folder) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return entry.name === '.git' ? [] : everyFile(path, root);
    return [relative(root, path).split(sep).join('/')];
  });
}

/** The tracked files of a checkout, so that a local run does not read node_modules or .env. Every file of another folder. */
function filesOf(folder) {
  if (!existsSync(join(folder, '.git'))) return everyFile(folder);
  const { status, stdout } = spawnSync('git', ['-C', folder, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (status !== 0) throw new Error('git could not list the files');
  return stdout.split('\0').filter((path) => path && existsSync(join(folder, path)));
}

/** The text of a file, or null when it is not text. UTF-16 is text with zero bytes in it. */
function textOf(path, bytes) {
  const text = decoded(path, bytes);
  return text?.includes('\0') ? null : text;
}

function decoded(path, bytes) {
  if (MEDIA.has(extname(path).toLowerCase())) return (bytes.toString('latin1').match(/[\x20-\x7e]{6,}/g) ?? []).join('\n');
  if (!bytes.includes(0)) return bytes.toString('utf8');
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString('utf16le');
  if (bytes[0] === 0xfe && bytes[1] === 0xff && bytes.length % 2 === 0) return Buffer.from(bytes).swap16().toString('utf16le');
  return null;
}

function readAllowed(path) {
  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() && !line.startsWith('#'))
    .map((line) => {
      const [file, value, reason] = line.split(' | ');
      if (!file || !value || !reason) throw new Error(`${path}: write path | regular expression | reason`);
      return { file, value: new RegExp(value) };
    });
}

function scan([gitleaks, allowList, source]) {
  const allowed = readAllowed(allowList);
  const folder = resolve(source);
  const work = mkdtempSync(join(tmpdir(), 'secret-scan-'));
  try {
    const copy = join(work, 'copy');
    mkdirSync(copy);
    const files = filesOf(folder);
    if (files.length === 0) throw new Error('the folder has no files');
    const copies = new Map();
    const own = [];
    const unreadable = [];
    for (const path of files) {
      const text = textOf(path, readFileSync(join(folder, path)));
      if (text === null) {
        unreadable.push(path);
        continue;
      }
      own.push(...ownFindings(path, text));
      partsOf(text).forEach((part, index) => {
        const name = `${index}${neutralName(path)}`;
        if (copies.has(name)) throw new Error(`two files have the same name in the copy: ${path}`);
        copies.set(name, { path, linesBefore: part.linesBefore });
        writeFileSync(join(copy, name), FIRST_LINE + part.text);
      });
    }

    // A setting of the person's own could turn rules off.
    const withoutSettings = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GITLEAKS_')));
    const reportFile = join(work, 'report.json');
    const { status, stderr, error } = spawnSync(
      gitleaks,
      [
        'dir',
        '.',
        '--no-banner',
        '--no-color',
        '--ignore-gitleaks-allow',
        '--exit-code',
        '3',
        '--report-format',
        'json',
        '--report-path',
        reportFile,
      ],
      { cwd: copy, encoding: 'utf8', env: withoutSettings },
    );
    // The report has the secrets, so that the allow list can look at them. It is in this user's own temporary folder, as the
    // copy is, and nothing prints them.
    // 3 is a finding. Any other code, or a warning about a file, means that it did not read everything.
    if (error || (status !== 0 && status !== 3) || /\b(ERR|FTL)\b/.test(stderr))
      throw new Error(`gitleaks did not finish (exit ${status}): ${error?.message ?? stderr}`);

    const reported = JSON.parse(readFileSync(reportFile, 'utf8'));
    if (status === 3 && reported.length === 0) throw new Error('gitleaks found something and its report is empty');
    const all = reported
      .map(({ File, StartLine, RuleID, Secret }) => {
        const { path, linesBefore } = copies.get(File);
        return { path, line: StartLine - 1 + linesBefore, rule: RuleID, secret: Secret };
      })
      .concat(own);
    // Two parts of a long file can have the same finding.
    const found = new Set(
      all
        .filter(({ path, secret }) => !allowed.some((entry) => entry.file === path && entry.value.test(secret)))
        .map(({ path, line, rule }) => `${path}:${line} ${rule}`),
    );
    for (const finding of found) console.log(finding);
    for (const path of unreadable) console.log(`${path} cannot be read as text, so nobody can say what it holds`);
    const total = found.size + unreadable.length;
    console.log(`Secret scan: ${total} findings in ${files.length} files.`);
    return total > 0 ? 1 : 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

try {
  process.exitCode = scan(process.argv.slice(2));
} catch (error) {
  console.error(`secret-scan: ${error.message}`);
  process.exitCode = 2;
}
