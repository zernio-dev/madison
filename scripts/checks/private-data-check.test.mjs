import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findPrivateData, parseAllowed, parseWords, report } from './private-data-check.mjs';

const SCRIPT = fileURLToPath(new URL('./private-data-check.mjs', import.meta.url));
const made = [];
after(() => made.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

function folderWith(files) {
  const folder = mkdtempSync(join(tmpdir(), 'private-data-'));
  made.push(folder);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
  return folder;
}

// A made-up company: its ad account, a campaign, a person and an address.
const OWN =
  '[accounts]\n555-?010-?4477\n[campaigns]\nAcme - Search - \\w+\n[staff]\n\\bRobin Vale\\b\n[ÒO]na Roca\n[emails]\n[\\w.]+@acme\\.example\n';
const own = parseWords(OWN, { name: 'own', secret: true });
const run = (args, words) => {
  const { MADISON_PRIVATE_WORDS: _, ...env } = process.env;
  const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: words ? { ...env, MADISON_PRIVATE_WORDS: words } : env,
  });
  return { status, output: stdout + stderr };
};

test('finds account ids, campaign names, staff names and emails in data files, not only in code', () => {
  const folder = folderWith({
    'web/demo.json': JSON.stringify({ nodes: [{ who: 'Robin Vale', text: 'Pause `Acme - Search - Cargo` in act_5550104477' }] }),
    'data/export.csv': 'campaign,owner\nAcme - Search - Rental,robin@acme.example\n',
    'data/rows.ndjson': '{"id":"ok"}\n{"customer":"555-010-4477"}\n',
    'src/ids.ts': "export const ID = '5550104477';\n",
    'clean.json': '{"customer":"1234567890","who":"Sam"}',
  });

  const found = findPrivateData({ folder, words: own }).map(({ path, category, place }) => `${path} ${category} ${place}`);

  assert.deepEqual(found, [
    'data/export.csv campaigns 2:1',
    'data/export.csv emails 2:24',
    'data/rows.ndjson accounts 2:14',
    'src/ids.ts accounts 1:20',
    'web/demo.json accounts 1:76',
    'web/demo.json campaigns 1:46',
    'web/demo.json staff 1:19',
  ]);
});

test('reads a letter that JSON writes as an escape, and looks at file names', () => {
  const folder = folderWith({ 'a.json': '{"who":"\\u00d2na Roca"}', 'notes/act_5550104477.txt': 'nothing' });

  assert.deepEqual(
    findPrivateData({ folder, words: own }).map(({ path, category, place }) => [path, category, place]),
    [
      ['a.json', 'staff', '1:9'],
      ['notes/act_***.txt', 'accounts', 'file name'],
    ],
  );
});

test('a line that is there again counts each time, in the same file and in another one, next to lines with nothing in them', () => {
  const lines = ['{', 'Robin Vale', '{', 'Robin%20Vale', 'Robin Vale', '{', 'Robin+Vale'].join('\n');
  const findings = findPrivateData({ folder: folderWith({ 'a.txt': lines, 'b.txt': lines }), words: own });
  assert.deepEqual(
    findings.map(({ path, place }) => `${path} ${place}`),
    ['a.txt 2:1', 'a.txt 4:1', 'a.txt 5:1', 'a.txt 7:1', 'b.txt 2:1', 'b.txt 4:1', 'b.txt 5:1', 'b.txt 7:1'],
  );
});

test('a line that may pass in one file counts in every other file, before and after it', () => {
  const line = 'Ask Robin Vale.\n';
  const allowed = parseAllowed('b.txt | [staff] | a made-up name', 'allow');
  const folder = folderWith({ 'a.txt': line, 'b.txt': `${line}{\n${line}`, 'c.txt': line });
  const findings = findPrivateData({ folder, words: own, allowed });
  assert.deepEqual(
    findings.map(({ path, place }) => `${path} ${place}`),
    ['a.txt 1:5', 'c.txt 1:5'],
  );
  assert.equal(allowed[0].used, true);
});

test('a word at the start and at the end of a line counts, also in a very long line and next to odd characters', () => {
  const long = `Robin Vale ${'word '.repeat(100_000)}Robin Vale`;
  const folder = folderWith({
    'a.txt': ['Robin Vale is here', 'here is Robin Vale', long, '\u200bRobin Vale\u{1F600}', 'Robin Vale\r'].join('\n'),
  });
  assert.deepEqual(
    findPrivateData({ folder, words: own }).map(({ place }) => place),
    ['1:1', '2:9', '3:1', `3:${long.length - 9}`, '4:2', '5:1'],
  );
});

test('two Latin-1 lines that look the same as UTF-8 are read each on its own', () => {
  // Both first letters are not good UTF-8 and read as the same mark. Only the second line has the name.
  const folder = folderWith({ 'a.txt': Buffer.from('\u00ffna Roca\n\u00d2na Roca\n', 'latin1') });
  assert.deepEqual(
    findPrivateData({ folder, words: own }).map(({ place }) => place),
    ['2:1'],
  );
});

test('a data file that is not text is a finding, an image is not', () => {
  const folder = folderWith({ 'dump.sqlite': Buffer.from([1, 0, 2]), 'logo.png': Buffer.from([1, 0, 2]) });

  assert.deepEqual(
    findPrivateData({ folder, words: own }).map(({ path, category }) => [path, category]),
    [['dump.sqlite', 'unreadable']],
  );
});

test('the report never shows a word of the private list', () => {
  const folder = folderWith({ 'a.json': '{"who":"Robin Vale"}' });

  const text = report(findPrivateData({ folder, words: own }));

  assert.match(text, /a\.json\n {2}staff: 1, at 1:9\n/);
  assert.match(text, /1 findings in 1 files/);
  assert.doesNotMatch(text, /Robin/);

  const encoded = report(findPrivateData({ folder: folderWith({ 'robin%40acme.example.txt': 'x' }), words: own }));
  assert.match(encoded, /\*\*\*/);
  assert.doesNotMatch(encoded, /robin/i);
  assert.doesNotMatch(report(findPrivateData({ folder: folderWith({ 'Robin+Vale.txt': 'x' }), words: own })), /robin/i);
});

test('an allowed match passes in its own file only', () => {
  const words = parseWords('[hosting]\nvercel', { name: 'words', secret: false });
  const folder = folderWith({ 'NOTICES.md': 'Copyright Vercel, Inc.', 'other.md': 'Vercel' });

  const findings = findPrivateData({ folder, words, allowed: parseAllowed('NOTICES.md | vercel | the licence asks for it', 'allow') });

  assert.deepEqual(
    findings.map(({ path }) => path),
    ['other.md'],
  );
  assert.throws(() => parseAllowed('NOTICES.md | vercel', 'allow'), /allow:1/);
});

test('finds a word in the forms that data files write it in', () => {
  const folder = folderWith({
    'a.json': '{"text":"Hello\\nRobin Vale approved"}',
    'b.txt': 'mailto:robin%40acme.example',
    'c.html': 'robin&#64;acme.example',
    'd.txt': 'O\u0300na Roca',
    'e.txt': 'act_5550104477_old by_Robin Vale_2',
    'f.txt': 'Robin Valera',
    'g.txt': 'utm=Robin+Vale',
    'h.html': '&Ograve;na Roca',
    'i.csv': Buffer.from('\u00d2na Roca', 'latin1'),
    'j.js': "'\\xd2na Roca'",
    'k.txt': 'Robin\u00a0Vale',
    'l.txt': '\ufffd \u00d2na Roca',
  });

  assert.deepEqual(
    findPrivateData({ folder, words: own }).map(({ path, category }) => `${path} ${category}`),
    [
      'a.json staff',
      'b.txt emails',
      'c.html emails',
      'd.txt staff',
      'e.txt accounts',
      'e.txt staff',
      'g.txt staff',
      'h.html staff',
      'i.csv staff',
      'j.js staff',
      'k.txt staff',
      'l.txt staff',
    ],
  );
});

test('reads the plain text inside a picture, and a folder named node_modules', () => {
  const folder = folderWith({
    'logo.png': Buffer.concat([Buffer.from([0x89, 0, 1]), Buffer.from('Author: Robin Vale'), Buffer.from([0])]),
    'node_modules/x/index.js': '// Robin Vale',
    'a.png': Buffer.concat([Buffer.from([0x89, 0]), Buffer.from('by Robin Vale'), Buffer.from([0xe9, 0])]),
    'b.png': Buffer.concat([Buffer.from([0x89, 0]), Buffer.from('\u00d2na Roca'), Buffer.from([0])]),
  });

  assert.deepEqual(
    findPrivateData({ folder, words: own }).map(({ path }) => path),
    ['a.png', 'b.png', 'logo.png', 'node_modules/x/index.js'],
  );
});

test('masks a private word in a file name', () => {
  const text = report(findPrivateData({ folder: folderWith({ 'people/Robin Vale.md': 'x' }), words: own }));

  assert.match(text, /people\/\*\*\*\.md\n {2}staff: 1, at file name/);
  assert.doesNotMatch(text, /Robin/);
});

test('the allow list lets a private match pass by its category, and `*` is for the public list only', () => {
  const folder = folderWith({ 'a.md': 'Robin Vale', 'b.md': 'Robin Vale' });

  const left = (allow) => findPrivateData({ folder, words: own, allowed: parseAllowed(allow, 'allow') }).map(({ path }) => path);

  assert.deepEqual(left('a.md | [staff] | a reason'), ['b.md']);
  assert.deepEqual(left('a.md | * | a reason'), ['a.md', 'b.md']);
});

test('`[category]=text` lets one exact name pass where it stands alone, and nothing longer or other', () => {
  const hosts = parseWords('[hosts]\nacme\\.example\ninternal\\.example\n', { name: 'hosts', secret: true });
  const allow = parseAllowed('README.md | [hosts]=acme.example | the public site, on purpose', 'allow');
  const left = (files) =>
    findPrivateData({ folder: folderWith(files), words: hosts, allowed: allow.map((entry) => ({ ...entry })) }).map(
      ({ path, place }) => `${path} ${place}`,
    );

  // The bare name, with or without https://, in a link, in text and at the end of a sentence.
  assert.deepEqual(
    left({
      'README.md':
        '<a href="https://acme.example">Acme</a>\nSee acme.example.\n[site](http://acme.example) and `acme.example`, ok\nacme.example\r\nSee acme.example.\r\n',
    }),
    [],
  );
  // A subdomain, a path, a longer name, a port, a query and a name inside another one are not the bare name.
  assert.deepEqual(
    left({
      'README.md':
        'x https://app.acme.example\ny https://acme.example/sign-in\nz acme.example/app\nw acme.example-staging\nv acme.example:3000\nu acme.example?a=1\nt www.acme.example\ns acme.example.evil.test\n',
    }),
    [
      'README.md 1:15',
      'README.md 2:11',
      'README.md 3:3',
      'README.md 4:3',
      'README.md 5:3',
      'README.md 6:3',
      'README.md 7:7',
      'README.md 8:3',
    ],
  );
  // Another word of the same category in that file, and the bare name in another file, still count.
  assert.deepEqual(left({ 'README.md': 'acme.example and internal.example', 'docs/a.md': 'acme.example' }), [
    'README.md 1:18',
    'docs/a.md 1:1',
  ]);
  // A name before it, a hidden character, an escape and a dot at the end of the name count. A tab is no gap (a URL ignores it). A capital letter is the same host, so it passes.
  const hidden = left({
    'README.md': [
      'x-acme.example',
      '@acme.example',
      'user@acme.example',
      'https://user@acme.example',
      '.acme.example',
      'x.\ufeffacme.example',
      'acme.example\ufeff.evil.test',
      'app%2eacme.example',
      'app&#46;acme.example',
      'ACME.EXAMPLE',
      'https://acme.example./x',
      'a\tacme.example\tb',
      'https://app.\tacme.example',
      'acme.example.\revil.test',
    ].join('\n'),
  });
  assert.deepEqual(hidden, [
    'README.md 1:3',
    'README.md 2:2',
    'README.md 3:6',
    'README.md 4:14',
    'README.md 5:2',
    'README.md 6:4',
    'README.md 7:1',
    'README.md 8:5',
    'README.md 9:5',
    'README.md 11:9',
    'README.md 12:3',
    'README.md 13:14',
    'README.md 14:1',
  ]);
  // The same name in a second, longer form in one picture still counts after a bare one passed.
  const picture = findPrivateData({
    folder: folderWith({ 'README.md': 'acme.example', 'a.png': 'acme.example then app.acme.example' }),
    words: hosts,
    allowed: parseAllowed('a.png | [hosts]=acme.example | a reason', 'allow'),
  });
  // README.md has no entry here, so it counts. a.png counts because of its second, longer name.
  assert.deepEqual(
    picture.map(({ path }) => path),
    ['README.md', 'a.png'],
  );
  // The entry is used when it lets a name pass, and `[category]=text` never lets a word of the public list pass.
  const used = allow.map((entry) => ({ ...entry }));
  findPrivateData({ folder: folderWith({ 'README.md': 'see acme.example' }), words: hosts, allowed: used });
  assert.equal(used[0].used, true);
  const publicWords = parseWords('[hosts]\nacme\\.example\n', { name: 'public', secret: false });
  assert.equal(
    findPrivateData({
      folder: folderWith({ 'README.md': 'acme.example' }),
      words: publicWords,
      allowed: parseAllowed('README.md | [hosts]=acme.example | a reason', 'allow'),
    }).length,
    1,
  );
  // The entry that matched nothing is reported by the command, as for any other entry.
  const unused = allow.map((entry) => ({ ...entry }));
  findPrivateData({ folder: folderWith({ 'README.md': 'no host here' }), words: hosts, allowed: unused });
  assert.equal(unused[0].used, false);
});

test('`[category]=app.text` lets that one subdomain pass where it stands alone, and no other subdomain', () => {
  const hosts = parseWords('[hosts]\nacme\\.example\n', { name: 'hosts', secret: true });
  const left = (files, allow = 'README.md | [hosts]=app.acme.example | the cloud, on purpose') =>
    findPrivateData({ folder: folderWith(files), words: hosts, allowed: parseAllowed(allow, 'allow') }).map(
      ({ path, place }) => `${path} ${place}`,
    );

  // The named subdomain, with or without https://, in a link, in text and at the end of a sentence. A capital letter is the same host.
  assert.deepEqual(left({ 'README.md': '<a href="https://app.acme.example">x</a>\nSee app.acme.example.\nAPP.ACME.EXAMPLE\n' }), []);
  // The bare name, another or a deeper subdomain, a path, a port, a longer name, a hidden character and a tab still count.
  assert.deepEqual(
    left({
      'README.md': [
        'acme.example',
        'www.acme.example',
        'x.app.acme.example',
        'myapp.acme.example',
        'https://app.acme.example/sign-in',
        'app.acme.example:3000',
        'app.acme.example-staging',
        'app.\ufeffacme.example',
        'app.\tacme.example',
        '.app.acme.example',
      ].join('\n'),
    }),
    [
      'README.md 1:1',
      'README.md 2:5',
      'README.md 3:7',
      'README.md 4:7',
      'README.md 5:13',
      'README.md 6:5',
      'README.md 7:5',
      'README.md 8:6',
      'README.md 9:6',
      'README.md 10:6',
    ],
  );
  // Only in the file of the entry.
  assert.deepEqual(left({ 'docs/a.md': 'app.acme.example' }), ['docs/a.md 1:5']);
  // An entry that is not host labels before the match never lets it pass.
  assert.deepEqual(left({ 'README.md': 'a/acme.example' }, 'README.md | [hosts]=a/acme.example | a reason'), ['README.md 1:3']);
  // User info before or after it is not the named host.
  assert.deepEqual(left({ 'README.md': 'user@app.acme.example\nhttps://user@app.acme.example\nhttps://app.acme.example@evil.test\n' }), [
    'README.md 1:10',
    'README.md 2:18',
    'README.md 3:13',
  ]);
  // With the bare entry and the subdomain entry for one file, as the real allow list has them, each passes only its own name.
  const both = 'README.md | [hosts]=acme.example | the site\nREADME.md | [hosts]=app.acme.example | the cloud';
  assert.deepEqual(left({ 'README.md': 'acme.example app.acme.example www.acme.example' }, both), ['README.md 1:35']);
  // The entry is used when it lets the subdomain pass, and not otherwise.
  const used = parseAllowed('README.md | [hosts]=app.acme.example | a reason', 'allow');
  findPrivateData({ folder: folderWith({ 'README.md': 'www.acme.example' }), words: hosts, allowed: used });
  assert.equal(used[0].used, false);
  findPrivateData({ folder: folderWith({ 'README.md': 'app.acme.example' }), words: hosts, allowed: used });
  assert.equal(used[0].used, true);
  // One picture with the named subdomain and then another one: the second still counts.
  const picture = findPrivateData({
    folder: folderWith({ 'a.png': 'app.acme.example then www.acme.example', 'b.png': 'www.acme.example then app.acme.example' }),
    words: hosts,
    allowed: parseAllowed('a.png | [hosts]=app.acme.example | a reason\nb.png | [hosts]=app.acme.example | a reason', 'allow'),
  });
  assert.deepEqual(
    picture.map(({ path }) => path),
    ['a.png', 'b.png'],
  );
});

test('`[category]=app.text/path` lets that one address pass, and no other path, host, ending or file', () => {
  const hosts = parseWords('[hosts]\nacme\\.example\ninternal\\.example\n', { name: 'hosts', secret: true });
  const left = (files, allow = 'README.md | [hosts]=www.acme.example/show-case.mp4 | the video, on purpose') =>
    findPrivateData({ folder: folderWith(files), words: hosts, allowed: parseAllowed(allow, 'allow') }).map(
      ({ path, place }) => `${path} ${place}`,
    );
  const eachLine = (lines, allow) => left({ 'README.md': lines.join('\n') }, allow).map((place) => Number(place.match(/ (\d+):/)[1]));

  // The address in a link, in text and at the end of a sentence. A capital letter in the host is the same host.
  assert.deepEqual(
    left({
      'README.md':
        '<a href="https://www.acme.example/show-case.mp4">x</a>\n[x](https://www.acme.example/show-case.mp4)\nSee www.acme.example/show-case.mp4.\nhttps://WWW.ACME.EXAMPLE/show-case.mp4\n',
    }),
    [],
  );
  // The same host: no path, the root, another path, the start of the path, a longer one, a folder before it, other letters.
  const samehost = [
    'https://www.acme.example',
    'https://www.acme.example/',
    'https://www.acme.example/other.mp4',
    'https://www.acme.example/show-case',
    'https://www.acme.example/show-case.mp4.bak',
    'https://www.acme.example/show-case.mp4x',
    'https://www.acme.example/show-case.mp4-old',
    'https://www.acme.example/show-case.mp4/x',
    'https://www.acme.example/show-case.mp4/',
    'https://www.acme.example/a/show-case.mp4',
    'https://www.acme.example//show-case.mp4',
    'https://www.acme.example/../show-case.mp4',
    'https://www.acme.example/show-caseXmp4',
    'https://www.acme.example/Show-Case.mp4',
  ];
  assert.deepEqual(
    eachLine(samehost),
    samehost.map((_, index) => index + 1),
  );
  // Something behind the address: a query, a part after #, escapes of them, a hidden character, a tab, an @.
  const behind = [
    'https://www.acme.example/show-case.mp4?key=1',
    'https://www.acme.example/show-case.mp4#t=1',
    'https://www.acme.example/show-case.mp4&amp;a=1',
    'https://www.acme.example/show-case.mp4%3Fkey=1',
    'https://www.acme.example/show-case.mp4%2Fx',
    'https://www.acme.example/show-case.mp4;x',
    'https://www.acme.example/show-case.mp4:x',
    'https://www.acme.example/show-case.mp4\ufeff.evil',
    'https://www.acme.example/show-case.mp4\tx',
    'https://www.acme.example/show-case.mp4@evil.test',
  ];
  assert.deepEqual(
    eachLine(behind),
    behind.map((_, index) => index + 1),
  );
  // The same path on another host: the bare name, another and a deeper subdomain, a longer name, a port, user info, another word, another scheme.
  const otherhost = [
    'https://acme.example/show-case.mp4',
    'https://app.acme.example/show-case.mp4',
    'https://x.www.acme.example/show-case.mp4',
    'https://xwww.acme.example/show-case.mp4',
    'https://www.acme.example:3000/show-case.mp4',
    'https://www.acme.example.evil.test/show-case.mp4',
    'https://user@www.acme.example/show-case.mp4',
    'https://evil.test/www.acme.example/show-case.mp4',
    'http://www.acme.example/show-case.mp4',
    'HTTP://www.acme.example/show-case.mp4',
    'ftp://www.acme.example/show-case.mp4',
    '//www.acme.example/show-case.mp4',
    'https://www.internal.example/show-case.mp4',
  ];
  assert.deepEqual(
    eachLine(otherhost),
    otherhost.map((_, index) => index + 1),
  );
  // The address in another file.
  assert.deepEqual(left({ 'docs/a.md': 'https://www.acme.example/show-case.mp4' }), ['docs/a.md 1:13']);
  // Beside the address, another one in the same line still counts.
  assert.deepEqual(left({ 'README.md': 'www.acme.example/show-case.mp4 www.acme.example/other' }), ['README.md 1:36']);
  // An entry with a query, an empty or a dotted path part, or a slash at the end lets nothing pass.
  for (const path of ['/', '/a/', '/a?b=1', '//a', '/../a', '/*'])
    assert.deepEqual(eachLine([`www.acme.example${path}`], `README.md | [hosts]=www.acme.example${path} | a reason`), [1], path);
  // The entry with a path does not open the name, and the entry of the name does not open the path.
  assert.deepEqual(eachLine(['www.acme.example/show-case.mp4'], 'README.md | [hosts]=www.acme.example | a reason'), [1]);
  // The match itself can have a path too.
  assert.deepEqual(eachLine(['acme.example/a', 'acme.example/b', 'acme.example'], 'README.md | [hosts]=acme.example/a | a reason'), [2, 3]);
});

test('the real allow list lets the link to the showcase video pass in README.md, and no other address of that host', () => {
  // Built from parts, so that this file holds no match itself.
  const site = ['madison', 'sh'].join('.');
  const words = parseWords('[hosts]\nmadison\\.sh\n', { name: 'hosts', secret: true });
  const real = readFileSync(new URL('./private-data-allow.txt', import.meta.url), 'utf8');
  const left = (files) =>
    findPrivateData({ folder: folderWith(files), words, allowed: parseAllowed(real, 'allow') }).map(({ path }) => path);
  const video = `https://www.${site}/madison-showcase.mp4`;

  assert.deepEqual(left({ 'README.md': `<a href="${video}">x</a>\n` }), []);
  for (const other of [
    `${video}?a=1`,
    `${video}x`,
    video.replace('https', 'http'),
    `https://www.${site}`,
    `https://www.${site}/x`,
    `https://app.${site}/madison-showcase.mp4`,
  ])
    assert.deepEqual(left({ 'README.md': `<a href="${other}">x</a>\n` }), ['README.md'], other);
  assert.deepEqual(left({ 'SECURITY.md': `${video}\n`, 'apps/landing/README.md': `${video}\n` }), [
    'SECURITY.md',
    'apps/landing/README.md',
  ]);
});

test('a bad word list is refused, without showing the word', () => {
  const refused = (text, message) =>
    assert.throws(
      () => parseWords(text, { name: 'own', secret: true }),
      (error) => message.test(error.message) && !error.message.includes('Robin'),
    );
  refused('', /no words/);
  refused('[staff]\n# only a comment\n', /no words/);
  refused('Robin\n', /own:1: a word before/);
  refused('[staff]\nRobin(\n', /own:2: not a valid/);
  refused('[staff]\n(Robin)?\n', /own:2: matches an empty text/);
});

test('reports and passes by default, fails with --strict, and fails on a wrong setting in both', () => {
  const folder = folderWith({ 'a.json': '{"who":"Robin Vale"}', 'b.md': 'Runs on Vercel' });
  const words = join(folderWith({ 'own.txt': OWN }), 'own.txt');

  const open = run([folder], words);
  assert.equal(open.status, 0);
  assert.match(open.output, /2 findings in 2 files/);
  assert.match(open.output, /hosting \(vercel\): 1/);
  assert.equal(run(['--strict', folder], words).status, 1);
  // A pull request from a fork gets no secrets: a run without the list must not look like a pass.
  const noList = run(['--strict', folderWith({ 'clean.md': 'x' })]);
  assert.equal(noList.status, 2);
  assert.match(noList.output, /set MADISON_PRIVATE_WORDS/);

  const hostingOnly = run([folder]);
  assert.match(hostingOnly.output, /MADISON_PRIVATE_WORDS is not set/);
  assert.match(hostingOnly.output, /1 findings in 1 files/);

  assert.equal(run([folder], join(folder, 'missing.txt')).status, 2);
  assert.equal(run([]).status, 2);
  assert.equal(run([join(folder, 'missing')]).status, 2);
});

test('the real allow list lets only the support address pass in SECURITY.md, CODE_OF_CONDUCT.md and TRADEMARK.md', () => {
  const words = parseWords('[emails]\n[\\w.%+-]+@zernio\\.com\n', { name: 'emails', secret: true });
  const real = readFileSync(new URL('./private-data-allow.txt', import.meta.url), 'utf8');
  const left = (files) =>
    findPrivateData({ folder: folderWith(files), words, allowed: parseAllowed(real, 'allow') }).map(
      ({ path, place }) => `${path} ${place}`,
    );

  // Built from parts, so that this file holds no match itself.
  const at = (name) => `${name}@${['zernio', 'com'].join('.')}`;
  const ok = `Send an email to **${at('support')}**. Or write to ${at('support')}.\n`;
  assert.deepEqual(left({ 'SECURITY.md': ok, 'CODE_OF_CONDUCT.md': ok, 'TRADEMARK.md': ok }), []);
  // A person's address, in the same files, is a finding. So is the support address in another file.
  assert.deepEqual(left({ 'SECURITY.md': `Send an email to **${at('someone')}**.\n` }), ['SECURITY.md 1:20']);
  assert.deepEqual(left({ 'TRADEMARK.md': `x ${at('support')}.evil.test\n` }), ['TRADEMARK.md 1:3']);
  assert.deepEqual(left({ 'README.md': `${at('support')}\n` }), ['README.md 1:1']);
});

test('the public list finds ids and hosts of hosting services, and lets ordinary text pass', () => {
  const list = readFileSync(new URL('./private-words.txt', import.meta.url), 'utf8');
  const words = parseWords(list, { name: 'private-words.txt', secret: false });
  // Built from parts, so that this file holds no match itself.
  const hex = (digit, length) => digit.repeat(length);
  const dot = (...parts) => parts.join('.');
  // Each sample is found by the pattern for it: the words that remain when the id of 32 hex digits is taken out still find it.
  const withoutHex = words.filter(({ pattern }) => !pattern.source.includes('{32}'));
  const hits = (text, list = withoutHex) => findPrivateData({ folder: folderWith({ 'f.txt': text }), words: list }).length;
  const bad = [
    ['a project id', ['prj', hex('b', 10) + hex('7', 10)].join('_')],
    ['a team id', ['team', hex('c', 12) + '9'].join('_')],
    ['a tunnel host', dot('abc', 'cfargotunnel', 'com')],
    ['a tailnet host', dot('box', 'tail1234', 'ts', 'net')],
    ['a public address', `ssh root@${dot('93', '184', '216', '34')}`],
    ...[
      dot('172', '15', '0', '1'),
      dot('172', '32', '0', '1'),
      dot('100', '63', '0', '1'),
      dot('100', '128', '0', '1'),
      dot('11', '0', '0', '1'),
    ].map((ip) => [`an address next to a reserved range (${ip.split('.')[0]})`, `host ${ip}`]),
    ['a public address in a URL', `http://${dot('93', '184', '216', '34')}:8080/x`],
    ['a host of a Worker', `https://${dot('web', 'acme-team', 'workers', 'dev')}/api/health`],
    ['a subdomain after a wildcard', `https://*.${dot('acme', 'workers', 'dev')}`],
    ['a subdomain after a placeholder', `https://<name>.${dot('acme', 'workers', 'dev')}`],
    ['an Access team host', `https://${dot('acme', 'cloudflareaccess', 'com')}/cdn-cgi`],
    ['a Stream customer host', `https://${dot('customer-abc123', 'cloudflarestream', 'com')}/v/1`],
  ];
  for (const [what, text] of bad) assert.ok(hits(text) > 0, `${what} is not found`);
  assert.ok(hits(`account_id = "${hex('c', 16)}${hex('4', 16)}"`, words) > 0, 'an id of 32 hex digits is not found');

  const fine = [
    [
      'reserved addresses',
      'on 127.0.0.1 and 0.0.0.0, from 10.0.0.1, 192.168.1.5, 172.18.0.1, 192.0.2.1, 203.0.113.9, 198.51.100.7, 100.64.1.1',
    ],
    [
      'more reserved ranges',
      `link-local ${dot('169', '254', '1', '1')}, benchmark ${dot('198', '18', '0', '1')}, multicast ${dot('224', '0', '0', '1')}, shared ${dot('100', '127', '0', '1')}`,
    ],
    ['well-known resolvers', 'dns 1.2.3.4, 1.1.1.1, 1.0.0.1, 8.8.8.8, 8.8.4.4, 9.9.9.9'],
    ['a version', 'Chrome/124.0.0.0 Safari/537.36, version 1.0.0.0, v4.17.21.1, 2.4.2 and 1.20261203.3759'],
    ['a picture path', '<path d="M12.5,3.29.54.72,1.31,1.2z M2 3.29.54.72 4z"/>'],
    ['a table name', 'team_notifications, team_collaborators, dpl_abcdefghijkl, TEAM_SUBSCRIPTION_PLANS'],
    ['hashes', `a hash of 40 hex digits ${hex('e', 40)} and 64: ${hex('a1', 32)}`],
    ['public product hosts', 'mcp.zernio.com, https://docs.example.com/issue-tracking, https://www.example.com/my-integrations'],
    [
      'the cloud products and packages',
      'Cloudflare Workers, Durable Objects, R2, Hyperdrive, Queues, Workflows, AI Gateway, Turnstile, Sandbox, wrangler deploy, @cloudflare/vite-plugin',
    ],
    ['a placeholder host of a Worker', `https://<name>.<subdomain>.${dot('workers', 'dev')} and the ${dot('workers', 'dev')} domain`],
  ];
  for (const [what, text] of fine) assert.equal(hits(text, words), 0, `${what} is found`);
});
