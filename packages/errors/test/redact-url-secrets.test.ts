import { describe, expect, it } from 'vitest';
import { isCredentialName, redactUrlSecrets } from '../src/redact-url-secrets.ts';

// Every credential below is invented: the right shape, no real value.
const KEY = `sk_${'a1'.repeat(32)}`;
const RESTRICTED_KEY = `zrk_${'b2'.repeat(32)}`;
const CONNECT_TOKEN = 'c3'.repeat(24);
const PENDING_TOKEN = 'd4'.repeat(32);
const GOOGLE_TOKEN = `ya29.a0${'Fake_Google-Token1'.repeat(4)}`;
const JWT = `eyJ${'hbGciOiJ1bml0'.repeat(2)}.eyJ${'zdWIiOiJ0ZXN0'.repeat(2)}.${'s1gn_ature-'.repeat(4)}`;
const JWE = `eyJ${'hbGciOiJkaXIi'.repeat(2)}..${'iv0_'.repeat(4)}.${'c1pher-'.repeat(6)}.${'t4g_'.repeat(5)}`;
const ACCOUNT_ID = '0123456789abcdef01234567';
const UUID = '00000000-1111-2222-3333-444444444444';

const encodeTimes = (text: string, times: number): string => (times === 0 ? text : encodeTimes(encodeURIComponent(text), times - 1));

describe('redactUrlSecrets', () => {
  it('masks an apiKey query param on a request path and keeps the others', () => {
    expect(redactUrlSecrets(`/api/v1/email/messages?folder=INBOX&apiKey=${KEY}&limit=5`)).toBe(
      '/api/v1/email/messages?folder=INBOX&apiKey=***&limit=5',
    );
  });

  it('masks every secret-looking param name, case-insensitively', () => {
    const names = ['apiKey', 'api_key', 'key', 'token', 'access_token', 'refresh_token', 'secret', 'password', 'APIKEY', 'Password'];
    for (const name of names) {
      expect(redactUrlSecrets(`/api/v1/email/folders?${name}=hunter2&page=1`)).toBe(`/api/v1/email/folders?${name}=***&page=1`);
    }
  });

  it.each([
    'connect_token',
    'connectToken',
    'tempToken',
    'temp_token',
    'pendingDataToken',
    'pending_data_token',
    'ticket',
    'x-api-key',
    'X-API-Key',
    'zernio_api_key',
    'apiToken',
    'bearer',
    'authorization',
    'id_token',
    'oauth_token',
    'oauth_token_secret',
    'oauth_verifier',
    'code_verifier',
    'client_secret',
    'fb_exchange_token',
    'input_token',
    'webhook_secret',
    'verification_token',
    'hub.verify_token',
    'my%5Ftoken',
    'auth[token]',
    'auth%5Btoken%5D',
    'sig',
    'signature',
    'hmac',
    'auth',
    'passwd',
    'pwd',
    'access_key',
    'secret_key',
    'subscription-key',
    'handoff_key',
    'resourcekey',
    'X-Amz-Signature',
    'X-Amz-Credential',
    'X-Amz-Security-Token',
    'X-Goog-Signature',
    'AWSAccessKeyId',
    'email',
    'userEmail',
    'emailAddress',
    'login_hint',
    'upload_id',
    'authorization_code',
  ])('masks the %s param and keeps its neighbours', (name) => {
    expect(redactUrlSecrets(`https://x.test/cb?accountId=${ACCOUNT_ID}&${name}=ann%40x.test-1&page=2`)).toBe(
      `https://x.test/cb?accountId=${ACCOUNT_ID}&${name}=***&page=2`,
    );
  });

  it('masks any param whose value is one of our keys, whatever its name', () => {
    expect(redactUrlSecrets(`/api/v1/posts?auth=${KEY}`)).toBe('/api/v1/posts?auth=***');
    expect(redactUrlSecrets(`/api/v1/posts?x=${encodeURIComponent(KEY)}`)).toBe('/api/v1/posts?x=***');
    expect(redactUrlSecrets(`/api/v1/posts?x=${RESTRICTED_KEY}&y=1`)).toBe('/api/v1/posts?x=***&y=1');
  });

  it('masks a param whose value is a provider token and keeps the same param holding an id', () => {
    expect(redactUrlSecrets(`/api/v1/connect/googlebusiness?accountId=${GOOGLE_TOKEN}&profileId=${ACCOUNT_ID}`)).toBe(
      `/api/v1/connect/googlebusiness?accountId=***&profileId=${ACCOUNT_ID}`,
    );
    expect(redactUrlSecrets(`/api/v1/accounts?accountId=${ACCOUNT_ID}`)).toBe(`/api/v1/accounts?accountId=${ACCOUNT_ID}`);
  });

  it('masks long OAuth codes and states, and keeps error codes, country codes and filters', () => {
    expect(redactUrlSecrets('/cb?code=4%2F0Afake_oauth-c0de_value&state=0123456789abcdef01234567-179000')).toBe('/cb?code=***&state=***');
    const kept = '/cb?code=190&error_code=google_permission_denied&state=CA&code=no_snapchat_public_profiles';
    expect(redactUrlSecrets(kept)).toBe(kept);
  });

  it('handles absolute URLs and keeps the fragment', () => {
    expect(redactUrlSecrets(`https://zernio.com/api/v1/posts?apiKey=${KEY}#top`)).toBe('https://zernio.com/api/v1/posts?apiKey=***#top');
  });

  it('masks the creator return handles, which re-open a Stripe onboarding link and a creator connect', () => {
    expect(redactUrlSecrets('/join/payouts/return?handle=eyJhbGciOiJkaXIi.x.y.z&refresh=1')).toBe(
      '/join/payouts/return?handle=***&refresh=1',
    );
    expect(redactUrlSecrets('https://zernio.com/join/connect/return?handle=eyJhbGciOiJkaXIi.x.y.z&connected=tiktok')).toBe(
      'https://zernio.com/join/connect/return?handle=***&connected=tiktok',
    );
  });

  it('masks the first pair of a query without its question mark, and keeps a lone pair of prose', () => {
    expect(redactUrlSecrets('email=ann%40x.test&page=2')).toBe('email=***&page=2');
    expect(redactUrlSecrets('ticket=fake-1&accountId=a1')).toBe('ticket=***&accountId=a1');
    expect(redactUrlSecrets('key=user:123')).toBe('key=user:123');
  });

  it('masks tokens an implicit grant returns in the fragment', () => {
    expect(redactUrlSecrets('https://x.test/cb#access_token=fake123&expires_in=60')).toBe(
      'https://x.test/cb#access_token=***&expires_in=60',
    );
  });

  it('masks credentials in the authority of a URL', () => {
    expect(redactUrlSecrets('https://ann:hunter2@hooks.x.test/in?a=1')).toBe('https://***@hooks.x.test/in?a=1');
    expect(redactUrlSecrets('postgres://role:p4ss@db.x.test:5432/app')).toBe('postgres://***@db.x.test:5432/app');
    expect(redactUrlSecrets('https://www.tiktok.com/@someone/video/7')).toBe('https://www.tiktok.com/@someone/video/7');
  });

  it('masks an email in a path and keeps handles and package versions', () => {
    expect(redactUrlSecrets('/api/v1/email/send-as/ann%40x.test?limit=1')).toBe('/api/v1/email/send-as/***?limit=1');
    expect(redactUrlSecrets('GET https://x.test/users/ann.b+c@mail.x.test/labels')).toBe('GET https://x.test/users/***/labels');
    const kept =
      'https://www.tiktok.com/@someone.co/video/7 at /app/node_modules/next@16.3.8/dist/a.js /node_modules/@scope/pkg/a.js /img/logo@2x.png /pkg@1.2.beta/x';
    expect(redactUrlSecrets(kept)).toBe(kept);
  });

  it('masks a key that sits in the path itself', () => {
    expect(redactUrlSecrets(`https://zernio.com/agent-quickstart.md%20My%20Zernio%20API%20key%20is%20${KEY}`)).toBe(
      'https://zernio.com/agent-quickstart.md%20My%20Zernio%20API%20key%20is%20***',
    );
  });

  it.each([
    [
      'https://api.telegram.org/file/bot123456789:AAHfakeTokenValueThatLooksRealAndIsLong/photo.jpg',
      'https://api.telegram.org/file/bot***/photo.jpg',
    ],
    [
      '/media/proxy?url=https%3A%2F%2Fapi.telegram.org%2Fbot123456789%3AAAHfakeTokenValueThatLooksRealAndIsLong%2FgetMe',
      '/media/proxy?url=https%3A%2F%2Fapi.telegram.org%2Fbot***%2FgetMe',
    ],
    ['https://hooks.slack.com/services/T0FAKE/B0FAKE/fakefakefake', 'https://hooks.slack.com/services/***'],
    ['https://discord.com/api/webhooks/123456789/fake-webhook_token?wait=true', 'https://discord.com/api/webhooks/***?wait=true'],
    ['https://hooks.zapier.com/hooks/catch/123/fake456/', 'https://hooks.zapier.com/hooks/***'],
    ['https://hook.eu1.make.com/fakefakefake123', 'https://hook.eu1.make.com/***'],
  ])('masks the capability in the path of %s', (url, expected) => {
    expect(redactUrlSecrets(url)).toBe(expected);
  });

  it.each([
    [`/dashboard/invite/${CONNECT_TOKEN}`, '/dashboard/invite/***'],
    [`https://zernio.com/join/c/${CONNECT_TOKEN}?connected=instagram`, 'https://zernio.com/join/c/***?connected=instagram'],
    [`GET /api/v1/platform-invites/${PENDING_TOKEN}/connect 200`, 'GET /api/v1/platform-invites/***/connect 200'],
    [`/login?callbackUrl=%2Fdashboard%2Finvite%2F${CONNECT_TOKEN}&a=1`, '/login?callbackUrl=%2Fdashboard%2Finvite%2F***&a=1'],
    [`{"path":"/upload/${CONNECT_TOKEN}"}`, '{"path":"/upload/***"}'],
  ])('masks the token in the path of our own link %s', (url, expected) => {
    expect(redactUrlSecrets(url)).toBe(expected);
  });

  it('masks URLs embedded in free text', () => {
    expect(redactUrlSecrets('fetch failed for https://x.test/a?token=abc&id=1: 500')).toBe(
      'fetch failed for https://x.test/a?token=***&id=1: 500',
    );
  });

  describe('nested URLs', () => {
    it('masks a secret in an unencoded nested URL', () => {
      expect(redactUrlSecrets(`/connect?redirect_url=https://app.x.test/cb?connect_token=${CONNECT_TOKEN}&page=2`)).toBe(
        '/connect?redirect_url=https://app.x.test/cb?connect_token=***&page=2',
      );
    });

    it.each([1, 2, 3])('masks a secret in a nested URL encoded %i time(s) and keeps the rest of it', (times) => {
      const nested = `https://app.x.test/cb?accountId=${ACCOUNT_ID}&connect_token=${CONNECT_TOKEN}&step=select_page`;
      const masked = `https://app.x.test/cb?accountId=${ACCOUNT_ID}&connect_token=@@&step=select_page`;
      expect(redactUrlSecrets(`/connect/facebook?redirect_url=${encodeTimes(nested, times)}&page=2`)).toBe(
        `/connect/facebook?redirect_url=${encodeTimes(masked, times).replace(/%(?:25)*40%(?:25)*40/, '***')}&page=2`,
      );
    });

    it('masks a whole-text encoded URL, a partly encoded one and one cut mid-escape', () => {
      expect(redactUrlSecrets(`https%3A%2F%2Fx.test%2Fcb%3FtempToken%3D${CONNECT_TOKEN}%26a%3D1`)).toBe(
        'https%3A%2F%2Fx.test%2Fcb%3FtempToken%3D***%26a%3D1',
      );
      expect(redactUrlSecrets(`/a?next=%2Fcb%3Ftoken=${CONNECT_TOKEN}&a=1`)).toBe('/a?next=%2Fcb%3Ftoken=***&a=1');
      expect(redactUrlSecrets(`/a?next=%2Fcb%3Ftoken%3D${CONNECT_TOKEN}%`)).toBe('/a?next=%2Fcb%3Ftoken%3D***');
    });

    it('masks a secret behind a separator escaped by a JSON or HTML writer', () => {
      expect(redactUrlSecrets('"next":"https://x.test/cb?a=1\\u0026token=abc\\u0026b=2"')).toBe(
        '"next":"https://x.test/cb?a=1\\u0026token=***\\u0026b=2"',
      );
      expect(redactUrlSecrets('"next":"https://x.test/cb?a\\u003d1\\u0026token\\u003dabc\\u0026b\\u003d2"')).toBe(
        '"next":"https://x.test/cb?a\\u003d1\\u0026token\\u003d***\\u0026b\\u003d2"',
      );
      expect(redactUrlSecrets('<a href="/cb?a=1&amp;token=abc&amp;b=2">')).toBe('<a href="/cb?a=1&amp;token=***&amp;b=2">');
    });

    it('masks a pending-data token and a token inside a nested API path', () => {
      expect(redactUrlSecrets(`/api/v1/connect/pending-data?token=${PENDING_TOKEN}`)).toBe('/api/v1/connect/pending-data?token=***');
      expect(redactUrlSecrets(`/login?callbackUrl=${encodeURIComponent(`/api/v1/connect/pending-data?token=${PENDING_TOKEN}`)}`)).toBe(
        '/login?callbackUrl=%2Fapi%2Fv1%2Fconnect%2Fpending-data%3Ftoken%3D***',
      );
    });

    it('masks an encoded email in a nested URL', () => {
      expect(redactUrlSecrets(`/login?callbackUrl=${encodeURIComponent('/invite?email=ann%40x.test&team=1')}`)).toBe(
        '/login?callbackUrl=%2Finvite%3Femail%3D***%26team%3D1',
      );
    });

    it('masks credentials inside URL-encoded JSON', () => {
      const userProfile = encodeURIComponent(JSON.stringify({ id: '42', access_token: 'fake-token-123', name: 'ok' }));
      const redacted = redactUrlSecrets(`/connect?userProfile=${userProfile}&step=1`);
      expect(redacted).not.toContain('fake-token-123');
      expect(decodeURIComponent(redacted)).toBe('/connect?userProfile={"id":"42","access_token":"***","name":"ok"}&step=1');
    });
  });

  describe('JSON and inspected objects inside a string', () => {
    it('masks credential fields and keeps the JSON parseable', () => {
      const body = JSON.stringify({
        id: '42',
        access_token: 'fake"quoted',
        connectToken: CONNECT_TOKEN,
        note: JSON.stringify({ refresh_token: 'fake-refresh-1', url: '/a?token=abc' }),
      });
      const redacted = redactUrlSecrets(body);
      for (const secret of ['quoted', CONNECT_TOKEN, 'fake-refresh-1', 'token=abc']) expect(redacted).not.toContain(secret);
      const parsed = JSON.parse(redacted);
      expect(parsed).toMatchObject({ id: '42', access_token: '***', connectToken: '***' });
      expect(JSON.parse(parsed.note)).toEqual({ refresh_token: '***', url: '/a?token=***' });
    });

    it('masks a credential field cut before its closing quote', () => {
      expect(redactUrlSecrets('{"id":"42","access_token":"fake-tok')).toBe('{"id":"42","access_token":"***');
    });

    it('ends a value cut inside an embedded body where the string around it ends', () => {
      const line = JSON.stringify({ body: '{"access_token":"fake12', accountId: 'a1' });
      expect(JSON.parse(redactUrlSecrets(line))).toEqual({ body: '{"access_token":"***', accountId: 'a1' });
      const twice = JSON.stringify({ line, requestId: 'req_1' });
      expect(JSON.parse(redactUrlSecrets(twice)).requestId).toBe('req_1');
      expect(redactUrlSecrets(twice)).not.toContain('fake12');
    });

    it.each([0, 1, 2])('reads backslashes and escaped quotes inside a value, at JSON depth %i', (depth) => {
      const body = { token: 'ab\\', secret: 'q"uo"ted', password: '\\"x', x: 1 };
      let text = JSON.stringify(body);
      for (let level = 0; level < depth; level += 1) text = JSON.stringify(text);
      let redacted: unknown = redactUrlSecrets(text);
      for (let level = 0; level <= depth; level += 1) redacted = JSON.parse(redacted as string);
      expect(redacted).toEqual({ token: '***', secret: '***', password: '***', x: 1 });
    });

    it('reads the field after a value that looks like one', () => {
      expect(redactUrlSecrets('{"secret":"x password=","token":"fake","note":"ok"}')).toBe('{"secret":"***","token":"***","note":"ok"}');
    });

    it('keeps JSON whole when a string ends in a credential name or a credential is a number', () => {
      const text = '{"message":"Failed to refresh access token:","at":"x","token":12345678,"list":["no secret="]}';
      expect(redactUrlSecrets(text)).toBe('{"message":"Failed to refresh access token:","at":"x","token":"***","list":["no secret="]}');
    });

    it('masks a field assigned inside a value, every cookie and a text split over lines', () => {
      expect(redactUrlSecrets('token: refresh_token="fakefake"')).toBe('token: refresh_token="***"');
      expect(redactUrlSecrets('Cookie: a=b; session=fake999 sent')).toBe('Cookie: *** sent');
      expect(redactUrlSecrets("{ secret: 'fake-1\\n' +\n    'fake-2\\n' +\n    'fake-3', id: 'a1' }")).toBe(
        "{ secret: '***' +\n    '***' +\n    '***', id: 'a1' }",
      );
      expect(redactUrlSecrets(`token=${'f4ke'.repeat(200)} done`)).toBe('token=*** done');
    });

    it('masks an encrypted private key', () => {
      const header = '-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,F4KE\n\nf4kef4ke\n';
      expect(redactUrlSecrets(`${header}-----END RSA PRIVATE KEY----- done`)).toBe('*** done');
      expect(redactUrlSecrets(JSON.stringify({ pem: header, id: 'a1' }))).toBe('{"pem":"***","id":"a1"}');
    });

    it('masks dotted names, lists and name-value pairs', () => {
      expect(redactUrlSecrets('{"$set":{"metadata.accessToken":"fake","metadata.name":"ok"}}')).toBe(
        '{"$set":{"metadata.accessToken":"***","metadata.name":"ok"}}',
      );
      expect(redactUrlSecrets("{ 'x-api-key': [ 'fake1234' ], 'set-cookie': [ 'a=b', 'c=d' ], accept: [ 'json' ] }")).toBe(
        "{ 'x-api-key': [ '***' ], 'set-cookie': [ '***', '***' ], accept: [ 'json' ] }",
      );
      expect(redactUrlSecrets("[ [ 'connect_token', 'fake-c-1' ], [ 'page', '2' ] ]")).toBe(
        "[ [ 'connect_token', '***' ], [ 'page', '2' ] ]",
      );
      expect(redactUrlSecrets('missing ["access_token","refresh_token"]')).toBe('missing ["access_token","refresh_token"]');
    });

    it('masks inspected search params as it masks a query', () => {
      expect(redactUrlSecrets("URLSearchParams { 'ticket' => 'fake', 'email' => 'ann@x.test', 'page' => '2' }")).toBe(
        "URLSearchParams { 'ticket' => '***', 'email' => '***', 'page' => '2' }",
      );
    });

    it('masks a private key block, whole or cut, split over lines or escaped', () => {
      const key = `-----BEGIN PRIVATE KEY-----\n${'f4ke'.repeat(16)}\n${'F4KE'.repeat(8)}\n-----END PRIVATE KEY-----\n`;
      for (const text of [
        `failed with ${key}`,
        JSON.stringify({ pem: key, id: 'a1' }),
        JSON.stringify({ pem: key.slice(0, 60), id: 'a1' }),
      ]) {
        expect(redactUrlSecrets(text)).not.toMatch(/f4ke/i);
      }
      expect(JSON.parse(redactUrlSecrets(JSON.stringify({ pem: key.slice(0, 60), id: 'a1' })))).toEqual({ pem: '***', id: 'a1' });
    });

    it('masks inspected objects and authorization headers', () => {
      expect(redactUrlSecrets("{ accessToken: 'fake-123', headers: { Authorization: 'Bearer fake0123456789abcdef' } }")).toBe(
        "{ accessToken: '***', headers: { Authorization: '***' } }",
      );
      expect(redactUrlSecrets('sent Bearer fake0123456789abcdef to x.test')).toBe('sent Bearer *** to x.test');
    });

    it('keeps flags, short labels and field names that only mention a token', () => {
      const untouched = [
        '{"hasConnectToken":true,"accessToken":null,"tokenExpiresAt":"2026-01-01","tokenType":"bearer","maxTokens":"4096"}',
        'Invalid OAuth access token - Cannot parse access token',
        'Bearer authentication is required',
        'refreshToken: missing',
        'select "access_token", "refresh_token" from "account_credentials" where "access_token" = $1',
      ];
      for (const value of untouched) expect(redactUrlSecrets(value)).toBe(value);
    });

    it('masks a credential assigned in free text or a form body', () => {
      expect(redactUrlSecrets(`refresh_token=${CONNECT_TOKEN}&grant_type=x`)).toBe('refresh_token=***&grant_type=x');
      expect(redactUrlSecrets(`connect_token: ${CONNECT_TOKEN} expired`)).toBe('connect_token: *** expired');
    });
  });

  it.each([
    ['a Google access token', GOOGLE_TOKEN],
    ['a Google refresh token', `1//0${'fakeRefresh_-1'.repeat(3)}`],
    ['a Google auth code', `4/0A${'fakeCode_-1'.repeat(3)}`],
    ['a Google API key', `AIza${'F4ke_'.repeat(7)}`],
    ['a Google API key of the newer form', `AQ.Ab${'F4ke_-'.repeat(8)}`],
    ['a Google client secret', `GOCSPX-${'f4ke_'.repeat(5)}`],
    ['a Zernio access token', `late_at_${'f4ke'.repeat(24)}`],
    ['a Zernio refresh token', `late_rt_${'f4ke'.repeat(24)}`],
    ['a Zernio code', `late_ac_${'f4ke'.repeat(24)}`],
    ['a Meta token', `EAA${'F4keMetaToken'.repeat(8)}`],
    ['an Instagram token', `IGAA${'F4keInstagram'.repeat(8)}`],
    ['a Threads token', `THAA${'F4keThreads'.repeat(8)}`],
    ['a LinkedIn token', `AQX${'F4ke-LinkedIn_'.repeat(14)}`],
    ['a TikTok token', `act.${'f4keTikTok!'.repeat(5)}`],
    ['a Pinterest token', `pina_${'F4KE'.repeat(10)}`],
    ['a Slack token', `xoxb-${'123456789'.repeat(2)}-fakefake`],
    ['a GitHub token', `ghp_${'f4ke'.repeat(9)}`],
    ['a Stripe key', `rk_live_${'f4ke'.repeat(6)}`],
    ['a Stripe signing secret', `whsec_${'f4ke'.repeat(8)}`],
    ['a Shopify token', `shpat_${'f4'.repeat(16)}`],
    ['an AI provider key', `sk-ant-${'f4ke-'.repeat(8)}`],
    ['an Anthropic key of another kind, with no digit', `sk-ant-usr-${'fake'.repeat(5)}`],
    ['the shortest Anthropic key', `sk-ant-${'fake'.repeat(4)}`],
    ['a HubSpot token', `pat-eu1-${UUID}`],
    ['a SendGrid key', `SG.${'f4ke'.repeat(5)}.${'f4ke'.repeat(8)}`],
    ['a log service token', `xaat-${UUID}`],
    ['an AWS access key id', `AKIA${'F4KE'.repeat(4)}`],
    ['a JWT', JWT],
    ['an encrypted JWT', JWE],
    ['one of our keys', KEY],
    ['one of our restricted keys', RESTRICTED_KEY],
  ])('masks %s wherever it appears', (_name, token) => {
    expect(redactUrlSecrets(token)).toBe('***');
    expect(redactUrlSecrets(`rejected ${token} for account ${ACCOUNT_ID}`)).toBe(`rejected *** for account ${ACCOUNT_ID}`);
    expect(redactUrlSecrets(JSON.stringify({ said: `rejected:\n${token}\nend` }))).toBe('{"said":"rejected:\\n***\\nend"}');
    expect(redactUrlSecrets(`https://x.test/v1/${token}/info`)).toBe('https://x.test/v1/***/info');
    expect(redactUrlSecrets(`/a?next=${encodeURIComponent(`https://x.test/cb?v=${token}`)}&page=2`)).not.toContain(
      encodeURIComponent(token),
    );
  });

  it('leaves look-alike platform ids and harmless params untouched', () => {
    const untouched = [
      '/api/v1/inbox/comments/A8sk_kAKbgQ',
      '/api/v1/inbox/conversations/1/messages/m_S5ygXXx0C_sk_abc/attachments/0',
      '/api/v1/posts?profileId=0123456789abcdef01234567&monkey=1&tokens=2',
      '/api/v1/posts?accountId=0123456789abcdef01234567&platform=google&requestId=req_01J9Z3&limit=10&sort=-createdAt',
      '/api/v1/accounts/0123456789abcdef01234567/health',
      '/join/creators',
      '/upload/settings',
      '/api/v1/platform-invites',
      'https://cdn.x.test/upload/1790000000000_0123456789abcdef_clip.mp4',
      '/api/public/kyc/status',
      '/v1/items?pageToken=CAUQAA&nextPageToken=abc123def456&next_token=x1&pagination_token=y2&syncToken=z3&idempotencyToken=w4',
      '/a?hasToken=true&requirePassword=false&hasEmail=true&country_code=ES&statusCode=404&keyword=abc&max_tokens=100',
      '/a?cursor=eyJpZCI6IjY1ZjAwMDAwMDAwMDAwMDAwMDAwMDAwMSJ9',
      'iad1::iad1::abcde-1790000000000-0123456789ab',
      'aWdfZAG1faXRlbToxOklHTWVzc2FnZAUlEOjE3ODQxNEAAF4keMetaToken0123456789F4keMetaToken0123456789F4keMetaToken0123456789',
      'sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
      UUID,
      'cache miss key=user:123',
      'urn:li:share:7123456789012345678',
      'https://www.instagram.com/reel/DAbc_123-x/?igsh=abc',
      'https://scontent.cdninstagram.com/v/t51/1.jpg?_nc_ht=scontent&oh=00_AfAbc&oe=67A1B2C3',
      'at refreshToken (/var/task/libs/token.ts:12:34)',
      'Retrying in 5000ms: 429 Too Many Requests',
      '/api/v1/posts',
      '',
    ];
    for (const value of untouched) expect(redactUrlSecrets(value)).toBe(value);
  });

  it('keeps an empty secret param as is', () => {
    expect(redactUrlSecrets('/api/v1/posts?apiKey=&a=1')).toBe('/api/v1/posts?apiKey=&a=1');
  });

  it('gives the same text back when run twice', () => {
    const once = redactUrlSecrets(
      `/a?token=abc&next=${encodeURIComponent(`https://x.test?connect_token=${CONNECT_TOKEN}`)} {"access_token":"fake-1"} Bearer fake0123456789abcdef`,
    );
    expect(redactUrlSecrets(once)).toBe(once);
  });

  it('stays fast on long hostile text', () => {
    const hostile = [
      '%25'.repeat(40_000),
      '&a'.repeat(60_000),
      `?${'a'.repeat(120_000)}`,
      '%3Fa'.repeat(30_000),
      'token'.repeat(24_000),
      '"token":"'.repeat(12_000),
      'eyJ'.repeat(40_000),
      'eyJaaaaaaaaaa.'.repeat(8_000),
      '\\'.repeat(120_000),
      'https://'.repeat(15_000),
      '://a'.repeat(30_000),
      'a-'.repeat(60_000),
      'Bearer '.repeat(17_000),
      'bot1'.repeat(30_000),
      '?a='.repeat(40_000),
      '?code=a'.repeat(17_000),
      '?token='.repeat(17_000),
      '25'.repeat(60_000),
      '%3Fcode%3D'.repeat(12_000),
      'token\\'.repeat(20_000),
      `token${' '.repeat(120_000)}`,
      'access_token: "'.repeat(8_000),
      '%22token%22%3A%22'.repeat(7_000),
      '\\u0026'.repeat(20_000),
      'sk_'.repeat(40_000),
      '[['.repeat(60_000),
      'token:'.repeat(20_000),
      'token='.repeat(20_000),
      'cookie=;'.repeat(15_000),
      '-----BEGIN PRIVATE KEY-----\\'.repeat(4_000),
      `-----BEGIN PRIVATE KEY-----${'\\'.repeat(100_000)}`,
      "token:'a'+\n".repeat(10_000),
      'act.'.repeat(30_000),
      'hook.'.repeat(20_000),
      '-----BEGIN PRIVATE KEY-----'.repeat(5_000),
      '-----BEGIN '.repeat(10_000),
      'URLSearchParams {'.repeat(8_000),
      '/a@a'.repeat(30_000),
      `/${'a.'.repeat(60_000)}`,
      '/a@' + 'a.'.repeat(60_000),
      "token: [ 'a1', ".repeat(8_000),
      "token:'a',".repeat(12_000),
      '["token",'.repeat(13_000),
      '\\"token":"'.repeat(10_000),
      'token["'.repeat(17_000),
      'sk-'.repeat(40_000),
    ];
    for (const text of hostile) {
      const startedAt = performance.now();
      redactUrlSecrets(text);
      expect(performance.now() - startedAt, text.slice(0, 20)).toBeLessThan(500);
    }
  });
});

describe('isCredentialName', () => {
  it('names credentials and not the fields that describe them', () => {
    for (const name of ['connect_token', 'tempToken', 'x-api-key', 'clientSecret', 'userPassword', 'Set-Cookie'])
      expect(isCredentialName(name)).toBe(true);
    for (const name of ['tokenExpiresAt', 'tokens', 'sessionId', 'key', 'accountId', 'pageToken', 'nextToken', 'email', 'monkey'])
      expect(isCredentialName(name)).toBe(false);
  });
});
