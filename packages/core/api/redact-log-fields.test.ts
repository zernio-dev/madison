import { describe, expect, it } from 'vitest';
import { redactLogFields } from './redact-log-fields';

// Every credential below is invented.
const CONNECT_TOKEN = 'c3'.repeat(24);
const SECRET_URL = `https://x.test/cb?accountId=a1&connect_token=${CONNECT_TOKEN}`;
const MASKED_URL = 'https://x.test/cb?accountId=a1&connect_token=***';

class ProviderError extends Error {
  constructor(
    message: string,
    readonly rawResponse: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

describe('redactLogFields', () => {
  it('masks credential-named fields at any depth and keeps what only describes them', () => {
    expect(
      redactLogFields({
        connect_token: CONNECT_TOKEN,
        connection: { tempToken: 'fake', pendingDataToken: 'fake', tokenExpiresAt: 1790000000, hasToken: true, accessToken: null },
        headers: [{ 'X-Api-Key': 'fake', 'set-cookie': ['a=b'] }],
        cvv: 123,
        accountId: 'a1',
        requestId: 'req_1',
        path: '/api/v1/posts',
        pageToken: 'CAUQAA',
        key: 'job:1',
        sessionId: 's1',
        email: 'ann@x.test',
      }),
    ).toEqual({
      connect_token: '[redacted]',
      connection: {
        tempToken: '[redacted]',
        pendingDataToken: '[redacted]',
        tokenExpiresAt: 1790000000,
        hasToken: true,
        accessToken: null,
      },
      headers: [{ 'X-Api-Key': '[redacted]', 'set-cookie': '[redacted]' }],
      cvv: '[redacted]',
      accountId: 'a1',
      requestId: 'req_1',
      path: '/api/v1/posts',
      pageToken: 'CAUQAA',
      key: 'job:1',
      sessionId: 's1',
      email: 'ann@x.test',
    });
  });

  it('masks the URLs inside strings, arrays and nested objects', () => {
    expect(
      redactLogFields({
        finalRedirectUrl: SECRET_URL,
        urls: [SECRET_URL],
        deep: { a: { b: { c: { d: { e: { f: { g: { h: SECRET_URL } } } } } } } },
      }),
    ).toEqual({
      finalRedirectUrl: MASKED_URL,
      urls: [MASKED_URL],
      deep: { a: { b: { c: { d: { e: { f: { g: { h: MASKED_URL } } } } } } } },
    });
  });

  it('keeps the message and own fields of a nested error, masked', () => {
    const error = new ProviderError(`GET ${SECRET_URL} failed`, '{"access_token":"fake-1","code":190}', 400);
    expect(redactLogFields({ err: error })).toEqual({
      err: {
        name: 'ProviderError',
        message: `GET ${MASKED_URL} failed`,
        rawResponse: '{"access_token":"***","code":190}',
        statusCode: 400,
      },
    });
  });

  it('drops the request and response an HTTP client hangs on its errors', () => {
    const error = Object.assign(new Error('Request failed'), {
      code: 'ERR_BAD_REQUEST',
      config: { headers: { Authorization: 'Bearer fake0123456789abcdef' }, data: 'client_secret=fake' },
      request: { path: SECRET_URL },
      response: { status: 400, config: { url: SECRET_URL } },
      toJSON: () => ({ config: { url: SECRET_URL, data: 'client_secret=fake' } }),
    });
    expect(redactLogFields(error)).toEqual({ name: 'Error', message: 'Request failed', code: 'ERR_BAD_REQUEST' });
  });

  it('masks a nested cause', () => {
    expect(redactLogFields({ err: new Error('outer', { cause: new Error(`inner ${SECRET_URL}`) }) })).toEqual({
      err: { name: 'Error', message: 'outer', cause: { name: 'Error', message: `inner ${MASKED_URL}` } },
    });
  });

  it('reads objects the way JSON does: URLs, dates and class instances', () => {
    class Delivery {
      url = new URL(SECRET_URL);
      at = new Date('2026-01-02T03:04:05.000Z');
      headers = { toJSON: () => ({ authorization: 'Bearer fake0123456789abcdef', accept: 'json' }) };
    }
    expect(redactLogFields({ delivery: new Delivery() })).toEqual({
      delivery: { url: MASKED_URL, at: '2026-01-02T03:04:05.000Z', headers: { authorization: '[redacted]', accept: 'json' } },
    });
  });

  it('masks a URL used as a field name', () => {
    expect(redactLogFields({ byUrl: { [SECRET_URL]: 200 } })).toEqual({ byUrl: { [MASKED_URL]: 200 } });
  });

  it('cuts a cycle instead of failing the log line', () => {
    const account: Record<string, unknown> = { id: 'a1', url: SECRET_URL };
    account.self = account;
    expect(redactLogFields(account)).toEqual({ id: 'a1', url: MASKED_URL, self: '[circular]' });
  });

  it('bounds objects that all point at each other', () => {
    const nodes = Array.from({ length: 10 }, (_, id): Record<string, unknown> => ({ id }));
    for (const node of nodes) node.peers = nodes;
    expect(JSON.stringify(redactLogFields(nodes[0])).length).toBeLessThan(1_000_000);
  });

  it('masks a header or param given as a pair, and keeps a list of two field names', () => {
    expect(
      redactLogFields({
        params: [
          ['connect_token', 'fake-c-1'],
          ['page', '2'],
        ],
        missing: ['access_token', 'refresh_token'],
      }),
    ).toEqual({
      params: [
        ['connect_token', '[redacted]'],
        ['page', '2'],
      ],
      missing: ['access_token', 'refresh_token'],
    });
  });

  it('keeps an object two fields share', () => {
    const owner = { id: 'u1' };
    expect(redactLogFields({ first: owner, second: owner })).toEqual({ first: owner, second: owner });
  });

  it('masks an object too deep to walk', () => {
    let deepest: Record<string, unknown> = { url: SECRET_URL, accessToken: 'fake-deep-1' };
    for (let level = 0; level < 20; level += 1) deepest = { next: deepest };
    const text = JSON.stringify(redactLogFields(deepest));
    expect(text).not.toContain(CONNECT_TOKEN);
    expect(text).not.toContain('fake-deep-1');
  });

  it('survives a getter or toJSON that throws', () => {
    expect(
      redactLogFields({
        id: 'a1',
        broken: {
          toJSON: () => {
            throw new Error('no');
          },
        },
      }),
    ).toEqual({ id: 'a1', broken: '[unreadable]' });
    expect(
      redactLogFields({
        get broken() {
          throw new Error('no');
        },
      }),
    ).toBe('[unreadable]');
  });
});
