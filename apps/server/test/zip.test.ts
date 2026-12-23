import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkEntryPath, readZip, ZIP_LIMITS, ZipError, type ZipLimits } from '../src/zip.ts'
import { rawZip, zipOf } from './zips.ts'

const refused = (zip: Buffer, reason: RegExp, limits: ZipLimits = ZIP_LIMITS) =>
  assert.throws(
    () => readZip(zip, limits),
    (err: unknown) => err instanceof ZipError && reason.test(err.message),
  )

test('a zip of the writer reads back the same files, packed or stored', async () => {
  const text = 'hello '.repeat(1000)
  const zip = await zipOf({ 'CLAUDE.md': text, 'knowledge/a.md': 'a', 'assets/logo.png': Buffer.from([0, 1, 2, 255]), 'empty.md': '' })
  const files = readZip(zip)
  assert.deepEqual(
    files.map((file) => [file.path, file.read().toString('latin1')]),
    [
      ['CLAUDE.md', text],
      ['knowledge/a.md', 'a'],
      ['assets/logo.png', Buffer.from([0, 1, 2, 255]).toString('latin1')],
      ['empty.md', ''],
    ],
  )
  assert.ok(zip.length < text.length, 'the text is deflated')
})

test('folder entries are taken and dropped, and a name with any letters is UTF-8', () => {
  const files = readZip(rawZip([{ name: 'knowledge/' }, { name: 'knowledge/café ünd 日本.md', data: Buffer.from('x'), method: 8 }]))
  assert.deepEqual(
    files.map((file) => file.path),
    ['knowledge/café ünd 日本.md'],
  )
})

test('a path that leaves the folder is refused, whole', () => {
  for (const name of [
    '../evil.md',
    'knowledge/../../evil.md',
    'a/./b.md',
    '/etc/passwd',
    'C:/evil.md',
    'c:evil.md',
    'a\\..\\b.md',
    'a//b.md',
    'a\u0000b.md',
    'a\nb.md',
  ]) {
    refused(
      rawZip([
        { name: 'ok.md', data: Buffer.from('ok') },
        { name, data: Buffer.from('x') },
      ]),
      /path|name/,
    )
  }
  assert.throws(() => checkEntryPath(''), ZipError)
  assert.deepEqual(checkEntryPath('a/b/'), { path: 'a/b', folder: true })
})

test('a link, a device, a pipe or a socket is refused', () => {
  for (const mode of [0o120777, 0o020644, 0o060644, 0o010644, 0o140644])
    refused(rawZip([{ name: 'evil', data: Buffer.from('/etc/passwd'), mode }]), /link or a special file/)
})

test('a folder without its slash, and a file with one, are refused', () => {
  refused(rawZip([{ name: 'a', mode: 0o40755 }]), /folder without a \//)
  refused(rawZip([{ name: 'a/', data: Buffer.from('x'), mode: 0o100644 }]), /folder without a \/|has data/)
})

test('too big, too many files and too much unpacked are refused before anything is unpacked', () => {
  const small = { ...ZIP_LIMITS, fileBytes: 10, totalBytes: 15, files: 2, zipBytes: 10_000, entries: 4 }
  refused(rawZip([{ name: 'a', data: Buffer.alloc(11) }]), /bigger than/, small)
  refused(
    rawZip([
      { name: 'a', data: Buffer.alloc(8) },
      { name: 'b', data: Buffer.alloc(8) },
    ]),
    /unpacked/,
    small,
  )
  refused(rawZip([{ name: 'a' }, { name: 'b' }, { name: 'c' }]), /more than 2 files/, small)
  refused(rawZip([{ name: 'a/' }, { name: 'b/' }, { name: 'c/' }, { name: 'd/' }, { name: 'e/' }]), /more than 4 entries/, small)
  refused(Buffer.alloc(10_001), /bigger than/, small)
  refused(rawZip([{ name: `${'a/'.repeat(25)}x` }]), /folders deep/)
  refused(rawZip([{ name: 'x'.repeat(1025) }]), /too long/)
})

test('a deflate stream that unpacks to more than it says stops at the limit', () => {
  // Says 10 bytes, holds a megabyte of zeros: the cap stops it, then the size check refuses it.
  const zip = rawZip([{ name: 'bomb', data: Buffer.alloc(1024 * 1024), method: 8, size: 10 }])
  const [file] = readZip(zip)
  assert.throws(
    () => file!.read(),
    (err: unknown) => err instanceof ZipError && /does not unpack|not the size/.test(err.message),
  )
})

test('a damaged zip is refused: not a zip, a wrong CRC, two headers that differ, entries on the same bytes', () => {
  refused(Buffer.from('not a zip at all, only text'), /not a zip/)
  refused(Buffer.alloc(0), /not a zip/)
  const good = rawZip([{ name: 'a.md', data: Buffer.from('hello') }])
  // One byte of the data changed: the CRC check fails on read.
  const bad = Buffer.from(good)
  bad[30 + 'a.md'.length] = 'j'.charCodeAt(0)
  assert.throws(() => readZip(bad)[0]!.read(), /CRC/)
  refused(rawZip([{ name: 'a.md', data: Buffer.from('x'), localName: 'b.md' }]), /headers/)
  refused(
    rawZip([
      { name: 'a.md', data: Buffer.from('x') },
      { name: 'b.md', data: Buffer.from('x'), offset: 0 },
    ]),
    /headers|share/,
  )
  refused(rawZip([{ name: 'a.md', data: Buffer.from('x'), flags: 0x801 }]), /encrypted/)
  refused(rawZip([{ name: 'a.md', data: Buffer.from('x'), method: 12 }]), /method 12/)
  // A cut zip: its directory is past the end.
  refused(good.subarray(0, good.length - 30), /not a zip|damaged/)
})

test('the same path twice, in other letters or Unicode form, and a path that is a file and a folder, are refused', () => {
  refused(rawZip([{ name: 'a.md' }, { name: 'A.md' }]), /twice/)
  refused(rawZip([{ name: 'caf\u00e9.md' }, { name: 'cafe\u0301.md' }]), /twice/)
  refused(rawZip([{ name: 'a' }, { name: 'a/b.md' }]), /a file and a folder/)
})

test('a name that is not UTF-8 is refused', () => {
  const zip = rawZip([{ name: 'ab.md' }])
  const at = zip.indexOf(Buffer.from('ab.md'), 30 + 5)
  zip[at] = 0xff
  zip[30] = 0xff
  refused(zip, /not UTF-8/)
})
