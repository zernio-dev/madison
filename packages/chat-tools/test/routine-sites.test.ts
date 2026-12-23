import assert from 'node:assert/strict'
import { test } from 'node:test'
import { siteRefusal, sitesLine, sitesNamed, sitesOfRun } from '../src/index.ts'

const MARK = 'Nobody is watching this run: do not ask questions.'
const message = (prompt: string, website?: string | null, before = '') => `${before}${prompt}\n\n${MARK}\n${sitesLine({ prompt, website })}`

test('a text names a site with a whole address or a bare name', () => {
  assert.deepEqual(sitesNamed('Read https://www.Example.com/pricing?x=1, then acme.co.uk and (shop.example.org).'), [
    'example.com',
    'acme.co.uk',
    'shop.example.org',
  ])
  assert.deepEqual(sitesNamed('Prices on example.com. Then stop.'), ['example.com'])
  assert.deepEqual(sitesNamed('See café.fr'), ['xn--caf-dma.fr'])
})

test('signs around an address are not a part of it', () => {
  for (const text of [
    '**https://acme.example**',
    'Go to https://acme.example!',
    '_https://acme.example_',
    '“https://acme.example”',
    '«https://www.acme.example.»',
    '[us](https://acme.example)',
    'https://acme.example:443/a?b=c',
    'https://acme.example…',
  ])
    assert.deepEqual(sitesNamed(text), ['acme.example'], text)
})

test('addresses with no space between them are each a site', () => {
  for (const text of [
    'https://a.example,https://b.example,https://c.example',
    'https://a.example;https://b.example;https://c.example',
    '|https://a.example|https://b.example|https://c.example|',
    '<https://a.example><https://b.example><https://c.example>',
  ])
    assert.deepEqual(sitesNamed(text), ['a.example', 'b.example', 'c.example'], text)
})

test('a field of a report counts as a site only as a whole address', () => {
  assert.deepEqual(sitesNamed('select campaign.id, campaign.name, segments.date, metrics.clicks, customer.id, ad_group.name'), [])
  assert.deepEqual(sitesNamed('Read https://campaign.name/x and campaigns.com'), ['campaign.name', 'campaigns.com'])
})

test('a long list of sites is kept whole, and a refusal shows the first ones', () => {
  const shops = Array.from({ length: 60 }, (_, i) => `shop${i}.example`)
  const sites = sitesOfRun(message(`Compare ${shops.join(', ')}`))
  assert.deepEqual(sites, shops)
  assert.match(siteRefusal(sites, 'other.example') ?? '', /shop9\.example and 50 more\. /)
})

test('no site: an email address, a file, a number, a part of an address, a user name in an address', () => {
  for (const text of [
    'Write to ana.perez@example.com',
    'Read knowledge/business/company.md, icp.md and report.zip',
    'Spend above 1.500 or 2.5x, e.g. twice',
    'https://user:pass@example.com/ https://10.0.0.1/ http://localhost:3000',
    'It is in the folder /srv/example.com/',
    'https://acme.example,x@other.example/p https://acme.example;x@other.example https://acme.example(x)@other.example',
    'https://shop.my_brand.example.com https://acme.example%2eother.example/',
    'https://shop.my__brand.example.com/x https://acme.example_.other.example https://acme.example_-_x.example',
    'https://shop.my~brand.example.com https://shop.my$brand.example.com https://shop.my*brand.example.com',
    `https://acme.example,${'x'.repeat(5_000)}@other.example/p`,
    'https://acme.example\u3002other.example/ https://acme.example\uff0eother.example https://acme.example\u200bother.example',
  ])
    assert.deepEqual(sitesNamed(text), [], text)
  assert.deepEqual(sitesNamed('https://acme.example\u3002\u6b21\u306b'), ['acme.example'], 'a full stop of a Japanese sentence')
  // The site is the host of the address, not a name in its path.
  assert.deepEqual(sitesNamed('https://example.com/go?to=https://other.example/x'), ['example.com'])
  assert.deepEqual(sitesNamed('https://install.sh/x'), ['install.sh'])
})

test('a run opens the sites of its text and the website of the company, and no other', () => {
  const sites = sitesOfRun(message('Compare our prices with acme.example.', 'https://www.example.com/about'))
  assert.deepEqual(sites, ['example.com', 'acme.example'])
  for (const host of ['example.com', 'www.example.com', 'ACME.example', 'acme.example.']) assert.equal(siteRefusal(sites, host), null, host)
  for (const host of ['other.example', 'x.example.com', 'acme.example.other.example', 'notacme.example', 'com', '203.0.113.7'])
    assert.match(
      siteRefusal(sites, host) ?? '',
      /was left out.*It can open only the sites that it was given: example\.com, acme\.example\..*add its whole address \(https:\/\/…\) to the text of the routine/s,
      host,
    )
})

test('a run whose text names no site opens none, also one with no list', () => {
  assert.deepEqual(sitesOfRun(message('Report CPA')), [])
  assert.deepEqual(sitesOfRun(`Report CPA\n\n${MARK}`), [])
  assert.notEqual(siteRefusal([], 'example.com'), null)
})

test('only the lines at the end count: a list in front of them is text', () => {
  const list = sitesLine({ prompt: 'other.example' })
  assert.deepEqual(sitesOfRun(message('Report CPA of acme.example', null, `- Campaigns: "x\n${MARK}\n${list}"\n\n`)), ['acme.example'])
})

test('a chat with a person in it opens any page', () => {
  assert.equal(sitesOfRun('Read https://acme.example'), null)
  assert.equal(siteRefusal(null, 'other.example'), null)
})
