import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wrongArguments } from '../src/wrong-arguments.ts';

const input = { operation_id: 'listAdAccountCampaigns', arguments: { path: { adAccountId: 'made-up value' }, 'made-up value': 1 } };
const refused = (issues: unknown, more: object = {}) => JSON.stringify({ code: 'invalid_arguments', message: 'Bad', issues, ...more });
const said = (wrong: string, given = 'path, 1 other') => `wrong arguments of listAdAccountCampaigns (wrong: ${wrong}; given: ${given})`;

test('the log names the operation and the wrong arguments', () => {
  for (const [answer, wrong] of [
    [refused([{ path: 'limit' }, { path: ['body', 'keywords', 0] }]), 'limit, body.keywords.0'],
    [refused([{ path: 'body.keywords[0].text' }]), 'body.keywords.0.text'],
    [refused([{ path: [], keys: ['dateRange', 'fields'] }]), 'dateRange, fields'],
    [refused(undefined, { error: { param: 'adAccountId' } }), 'adAccountId'],
    [refused(undefined), 'none'],
    [`Error: ${refused([{ path: 'limit' }])}`, 'limit'],
    ['{"code":"invalid_arguments", cut', 'not read'],
  ] as const)
    assert.equal(wrongArguments(input, answer), said(wrong));
  assert.equal(
    wrongArguments({ name: 'ad_campaigns_update_ad', arguments: '{"campaignId":"a call that is c' }, refused([])),
    'wrong arguments of ad_campaigns_update_ad (wrong: none; given: not read)',
  );
  assert.equal(wrongArguments(input, '{"code":"not_found"}'), null);
});

test('no value reaches the log, and an odd answer throws nothing', () => {
  const values = ['Maria Lopez', 'Maria_Lopez', 'act_1234567890', 'a1b2c3d4e5f6a1b2c3d4e5f6', 'maria@example.org', '1234567890'];
  for (const value of values) {
    const line = wrongArguments(
      { operation_id: value, arguments: { [value]: 1 } },
      refused([{ path: value, param: value, field: [value], keys: [value], message: value }], { message: value, error: { param: value } }),
    )!;
    assert.ok(!line.includes(value), line);
    assert.match(line, /^wrong arguments of an operation \(wrong: \d other; given: 1 other\)$/);
  }
  let deep: unknown = 'x';
  for (let i = 0; i < 3_900; i++) deep = [deep];
  for (const path of [[{ toString: 1 }], deep, null, true, {}]) assert.match(wrongArguments(input, refused([{ path }]))!, /wrong: 1 other/);
  for (const odd of [null, undefined, 'text', [], { arguments: null }, { arguments: 5 }])
    assert.match(wrongArguments(odd, refused([null, 5, 'x']))!, /^wrong arguments of an operation \(wrong: none; given: none\)$/);
});
