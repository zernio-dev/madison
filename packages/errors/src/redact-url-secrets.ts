/**
 * Masks credentials in text before it is stored (log lines, request logs): a bare path, an absolute URL,
 * or free text that embeds one. Param and field names stay, so the row still says what was sent.
 * It also runs outside Node: relative imports only, no Node APIs.
 */
import { TELEGRAM_BOT_TOKEN_IN_PATH } from './telegram-bot-token-pattern.ts';

const MASK = '***';

const ALREADY_MASKED = /^(?:\*\*\*|\[redacted\])$/i;
const FLAG_VALUE = /^(?:true|false|null|undefined)$/i;

// Suffixes, never substrings: `tokens`, `tokenExpiresAt` or `keyword` are fields we debug with.
const CREDENTIAL_NAME =
  /(?:token|secret|password|passwd|passphrase|apikey|accesskey|secretkey|privatekey|authorization|cookie|verifier|cvv|cvc|cardnumber)$/;
const PAGING_TOKEN_NAME = /(?:page|pagination|next|prev|previous|sync|continuation|cursor|idempotency)token$/;

// Secret only as a URL param: as log fields or prose, `key`, `email` or `signature` mean something else.
const SECRET_PARAM_NAMES = new Set([
  'key',
  'subscriptionkey',
  'handoffkey',
  'resourcekey',
  'awsaccesskeyid',
  'xamzcredential',
  'xgoogcredential',
  'ticket',
  'sig',
  'hmac',
  'jwt',
  'auth',
  'bearer',
  'pass',
  'pwd',
  'passcode',
  'otp',
  'uploadid',
  'email',
  'loginhint',
  'authcode',
  'oauthcode',
  'authorizationcode',
  'handle',
]);

// `&` and `=` raw, percent-encoded at any depth, or escaped by a JSON or HTML writer.
// A string that is only a query (`searchParams.toString()`, a form body) has no separator before its first pair.
const PAIR_SEPARATOR = String.raw`^(?=[^\s"'{}]*&)|[?&#](?:amp;)?|%(?:25)*(?:3f|26|23)|\\+u00(?:3f|26|23)`;
const PAIR_EQUALS = String.raw`=|%(?:25)*3d|\\+u003d`;
const PAIR_HEAD = new RegExp(String.raw`(${PAIR_SEPARATOR})((?:[\w.~$[\]-]|%(?:25)*(?:5b|5d|5f|2d|2e))+)(${PAIR_EQUALS})`, 'gi');
const RAW_VALUE_END = /[&\s"'#<>\\]/g;
// Enough of a value to judge it: judging whole values makes a long run of nested pairs quadratic.
const JUDGED_VALUE_CHARS = 256;

const FIELD_NAME = String.raw`[\w-]{0,40}?(?:token|secret|password|passwd|passphrase|api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|authorization|cookie|verifier)`;
// `"name":"value"`, `name: 'value'`, `name: [ 'value' ]`, `name=value`, up to where the value starts.
const FIELD_HEAD = new RegExp(
  String.raw`(?<![\w%-])(${FIELD_NAME})(\\*["'\x60]?\s*(?::|=>?)\s*(?:\[\s*)?)(?:(\\*)(["'\x60])|([^\s"'\x60\\,;&<>(){}[\]]{1,256}))`,
  'gi',
);
const NEXT_LIST_ITEM = /\s*(?:,|\+\n)\s*(\\*)(["'`])/y;
// How `util.inspect` splits a text over lines.
const NEXT_TEXT_CHUNK = /\s*\+\n\s*(\\*)(["'`])/y;
const BARE_REST = /[^\s"'`\\,;&<>(){}[\]]*/y;
const COOKIES_REST = /[^\s"'`\\,;&<>(){}[\]]*(?:;\s*[^\s"'`\\,;&<>(){}[\]]+)*/y;
const CLOSES_THE_STRING_AROUND = /^\s*(?:[,}\]]|$)/;
// A header or param given as a pair: `[ 'x-api-key', 'value' ]`.
const FIELD_PAIR = new RegExp(String.raw`(\[\s*(\\*["'\x60])(${FIELD_NAME})\2\s*,\s*\2)([^\s"'\x60\\,]{8,})(?=\2\s*\])`, 'gi');
const INSPECTED_PARAMS = /URLSearchParams \{[^{}]*\}/g;
const INSPECTED_PARAM = /'([\w.[\]-]{1,60})' => '([^'\r\n]*)'/g;
const ENCODED_FIELD = new RegExp(String.raw`(%(?:25)*22)(${FIELD_NAME})\1(%(?:25)*3a(?:%(?:25)*20|\+)?)\1((?:(?!\1)[^\s&"'#<>])*)`, 'gi');

const URL_USERINFO = /((?::|%(?:25)*3a)(?:\/|%(?:25)*2f){2})(?:(?!%(?:25)*(?:2f|3f|23|26))[^\s/?#&@"'<>\\])+?(@|%(?:25)*40)/gi;
const CAPABILITY_PATH =
  /(hooks\.slack\.com\/(?:services|workflows|triggers)\/|discord(?:app)?\.com\/api\/webhooks\/|hooks\.zapier\.com\/hooks\/|hook\.(?:[a-z0-9-]{1,10}\.)?(?:make|integromat)\.com\/|\.webhook\.office\.com\/webhookb2\/)[^\s"'?#&<>\\]+/gi;
const AUTH_SCHEME = /\b(Bearer|Basic)(\s+|\+|%(?:25)*20)([\w.~+/=-]{16,})/gi;

const PRIVATE_KEY_BEGIN = /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----/g;
const PRIVATE_KEY_END = /-----END [A-Z ]{0,30}PRIVATE KEY-----/g;
const CUT_PRIVATE_KEY = /[^"'`\\-]*(?:(?:\\+[nr]|-(?!----))[^"'`\\-]*)*/y;

// Requiring a long hex run keeps platform ids that merely contain `sk_` (`A8sk_kAKbgQ`, `m_..._sk_abc`) untouched.
const OUR_KEY = /(?:sk|zrk)_[0-9a-f]{32,}/gi;

const SLASH = String.raw`(?:\/|%(?:25)*2[fF])`;

const EMAIL_IN_PATH = new RegExp(
  String.raw`(${SLASH})(?:[\w.+-]|%(?:25)*2[bB]){1,64}(?:@|%(?:25)*40)(?!\d+\.\d|\d+x\.(?:png|jpe?g|webp|gif|svg|avif)\b)(?:[A-Za-z0-9-]{1,63}\.){1,6}[A-Za-z]{2,24}(?![\w.@-])`,
  'g',
);

// Our own pages and API paths whose last segment is the credential.
const OUR_LINK_ROUTES = [
  'join',
  'join/c',
  'join/p',
  'upload',
  'kyc',
  'sms-code',
  'sms-setup',
  'files/picker',
  'dashboard/invite',
  'api/whatsapp/verify',
  'api/workspaces/invites',
  'api/v1/platform-invites',
  'api/v1/files/picker-sessions',
  'api/webhook/tiktok-ads/leads',
  'api/public/kyc',
  'api/public/sms-code',
  'api/public/sms-registration',
  'api/public/branded-calling',
  'api/public/creator-campaigns',
];
const OUR_LINK = new RegExp(
  String.raw`((?:^|[\s"'=(,]|zernio\.com|%(?:25)*3d)${SLASH}(?:${OUR_LINK_ROUTES.join('|').replaceAll('/', SLASH)})${SLASH})[\w.~-]{20,}`,
  'gi',
);
// The lookbehind keeps opaque ids that contain one of these prefixes; a token right after an encoded separator, or after a line break or a tab
// that JSON wrote as `\n`, still counts.
const PROVIDER_TOKEN = new RegExp(
  String.raw`(?:(?<![\w-])|(?<=\\[nrt])|(?<=%(?:25){0,4}[0-9A-Fa-f]{2}))(?:${[
    String.raw`eyJ[\w-]{8,}\.(?:eyJ[\w-]*|[\w-]*\.[\w-]{8,})(?:\.[\w-]+){0,3}`,
    String.raw`ya29\.[\w.-]{20,}`,
    String.raw`1${SLASH}${SLASH}0[\w-]{20,}`,
    String.raw`4${SLASH}0A[\w-]{20,}`,
    // Google's API keys, of both forms.
    String.raw`AIza[\w-]{35}`,
    String.raw`AQ\.[\w-]{20,}`,
    String.raw`GOCSPX-[\w-]{20,}`,
    // Zernio's OAuth: access and refresh tokens, and codes.
    String.raw`late_(?:at|rt|ac)_[\w-]{16,}`,
    String.raw`EAA[A-Za-z0-9]{60,}`,
    String.raw`(?:IG|TH)(?:AA|QV)[\w-]{60,}`,
    String.raw`AQ[\w-]{150,}`,
    String.raw`(?:act|rft|clt)\.(?=[\w!.*-]{0,60}\d)[\w!.*-]{30,}`,
    String.raw`pin[acr][_.][\w.-]{30,}`,
    String.raw`xox[a-z]-[\w-]{10,}`,
    String.raw`xapp-[\w-]{20,}`,
    String.raw`gh[opsur]_[A-Za-z0-9]{30,}`,
    String.raw`github_pat_\w{30,}`,
    String.raw`[sr]k_(?:live|test)_[A-Za-z0-9]{16,}`,
    String.raw`whsec_[\w+=-]{20,}`,
    String.raw`shp[a-z]{2}_[0-9a-f]{32}`,
    // Every kind of Anthropic key or token, with a digit in it or not.
    String.raw`sk-ant-[\w-]{13,}`,
    String.raw`sk-(?=[\w-]{0,60}\d)[\w-]{30,}`,
    String.raw`(?:gsk_|xai-)[A-Za-z0-9]{20,}`,
    String.raw`pat-(?:na|eu)\d-[0-9a-f-]{36}`,
    String.raw`SG\.[\w-]{16,}\.[\w-]{16,}`,
    String.raw`xa[ap]t-[0-9a-f-]{36}`,
    String.raw`AKIA[A-Z0-9]{16}`,
  ].join('|')})`,
  'g',
);

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    return text;
  }
}

function compactName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** True for a field or param that holds a credential itself, never for one that describes it (`hasToken`, `tokenExpiresAt`) or pages a list. */
export function isCredentialName(name: string): boolean {
  const compact = compactName(name);
  return CREDENTIAL_NAME.test(compact) && !PAGING_TOKEN_NAME.test(compact);
}

function looksOpaque(value: string, minLength: number): boolean {
  if (value.length < minLength || /\s/.test(value)) return false;
  return /\d/.test(value) || (value.length >= 32 && /[a-z]/.test(value) && /[A-Z]/.test(value));
}

function isSecretParam(name: string, value: string): boolean {
  if (!value || ALREADY_MASKED.test(value) || FLAG_VALUE.test(value)) return false;
  const compact = compactName(safeDecode(name));
  if (isCredentialName(compact) || compact.endsWith('signature') || SECRET_PARAM_NAMES.has(compact)) return true;
  if (/email(?:address)?$/.test(compact)) return /@|%(?:25)*40/.test(value);
  // Also error codes, country codes and list filters: only a long opaque value is an OAuth one.
  if (compact === 'code' || compact === 'state') return looksOpaque(value, 16);
  return /^(?:sk|zrk)_/.test(safeDecode(value));
}

function valueEndPattern(separator: string, equals: string): RegExp {
  const encodedBy = [equals, separator].find((part) => part.startsWith('%'));
  if (!encodedBy) return RAW_VALUE_END;
  const depth = (encodedBy.length - '%26'.length) / '25'.length;
  return new RegExp(String.raw`[&\s"'#<>\\]|%(?:25){0,${depth}}(?:26|23)`, 'gi');
}

function findValueEnd({ text, start, end }: { text: string; start: number; end: RegExp }): number {
  end.lastIndex = start;
  return end.exec(text)?.index ?? text.length;
}

// Only the head of a pair is consumed, so a URL nested in a harmless value is read too, whatever its encoding depth.
function maskParams(text: string): string {
  let masked = '';
  let copiedTo = 0;
  for (const head of text.matchAll(PAIR_HEAD)) {
    const headAt = head.index ?? 0;
    if (headAt < copiedTo) continue;
    const [whole, separator, name, equals] = head as unknown as [string, string, string, string];
    const start = headAt + whole.length;
    const end = valueEndPattern(separator, equals);
    const judged = text.slice(start, start + JUDGED_VALUE_CHARS);
    if (!isSecretParam(name, judged.slice(0, findValueEnd({ text: judged, start: 0, end })))) continue;
    masked += text.slice(copiedTo, start) + MASK;
    copiedTo = findValueEnd({ text, start, end });
  }
  return masked + text.slice(copiedTo);
}

// A quote belongs to the value only when it is escaped one level deeper than the quote that opened it; any other one
// closes the value or, when a truncated body was embedded, the string around it.
function findQuotedEnd({ text, start, quote, slashes }: { text: string; start: number; quote: string; slashes: number }): number {
  const escapedOnce = 2 * slashes + 1;
  let run = 0;
  for (let at = start; at < text.length; at += 1) {
    const char = text[at];
    if (char === '\r' || char === '\n') return at;
    if (char === quote && run % (escapedOnce + 1) !== escapedOnce) return at - (run % (escapedOnce + 1));
    run = char === '\\' ? run + 1 : 0;
  }
  return text.length;
}

function maskQuoted({ text, start, quote, slashes }: { text: string; start: number; quote: string; slashes: string }): {
  masked: string;
  end: number;
} {
  const end = findQuotedEnd({ text, start, quote, slashes: slashes.length });
  const value = text.slice(start, end);
  return { masked: !value || ALREADY_MASKED.test(value) || FLAG_VALUE.test(value) ? value : MASK, end };
}

function maskFollowing({ text, start, next }: { text: string; start: number; next: RegExp }): { masked: string; end: number } {
  let masked = '';
  let end = start;
  for (;;) {
    next.lastIndex = end;
    const opening = next.exec(text);
    if (!opening) return { masked, end };
    const item = maskQuoted({ text, start: end + opening[0].length, quote: opening[2]!, slashes: opening[1]! });
    const closing = opening[1]! + opening[2]!;
    if (!text.startsWith(closing, item.end)) return { masked: masked + opening[0] + item.masked, end: item.end };
    masked += opening[0] + item.masked + closing;
    end = item.end + closing.length;
  }
}

function maskQuotedField({
  text,
  start,
  head,
}: {
  text: string;
  start: number;
  head: RegExpExecArray;
}): { masked: string; end: number } | undefined {
  const [, , assignment, slashes, quote] = head as unknown as [string, string, string, string, string];
  // `"message":"could not read the token:","next":1`: that quote closes the message.
  if (!/["'`]/.test(assignment) && CLOSES_THE_STRING_AROUND.test(text.slice(start, start + 8))) return undefined;
  const value = maskQuoted({ text, start, quote, slashes });
  const closing = slashes + quote;
  if (!text.startsWith(closing, value.end)) return value;
  const rest = maskFollowing({
    text,
    start: value.end + closing.length,
    next: assignment.includes('[') ? NEXT_LIST_ITEM : NEXT_TEXT_CHUNK,
  });
  return { masked: value.masked + closing + rest.masked, end: rest.end };
}

function maskBareField({
  text,
  start,
  head,
}: {
  text: string;
  start: number;
  head: RegExpExecArray;
}): { masked: string; end: number } | undefined {
  const [, name, assignment, , , bare] = head as unknown as [string, string, string, string, string, string];
  const isCookie = /cookie$/i.test(name) && bare.includes('=');
  if (!isCookie && !looksOpaque(bare, 8)) return undefined;
  const nameQuote = /^\\*["'`]/.exec(assignment)?.[0] ?? '';
  const restOfValue = isCookie ? COOKIES_REST : BARE_REST;
  restOfValue.lastIndex = start;
  return { masked: nameQuote + MASK + nameQuote, end: start + (restOfValue.exec(text)?.[0].length ?? bare.length) };
}

function maskFields(text: string): string {
  let masked = '';
  let copiedTo = 0;
  const heads = new RegExp(FIELD_HEAD);
  for (let head = heads.exec(text); head; head = heads.exec(text)) {
    const [whole, name, , , , bare] = head as unknown as [string, string, string, string, string, string | undefined];
    const start = head.index + whole.length - (bare?.length ?? 0);
    heads.lastIndex = start;
    if (!isCredentialName(name)) continue;
    const value = bare === undefined ? maskQuotedField({ text, start, head }) : maskBareField({ text, start, head });
    if (!value) continue;
    masked += text.slice(copiedTo, start) + value.masked;
    copiedTo = value.end;
    heads.lastIndex = value.end;
  }
  return masked + text.slice(copiedTo);
}

function findNext({ pattern, from, text }: { pattern: RegExp; from: number; text: string }): { start: number; end: number } | undefined {
  pattern.lastIndex = from;
  const match = pattern.exec(text);
  return match ? { start: match.index, end: match.index + match[0].length } : undefined;
}

function maskPrivateKeys(text: string): string {
  let masked = '';
  let copiedTo = 0;
  let end: { start: number; end: number } | undefined = { start: -1, end: -1 };
  for (let begin = findNext({ pattern: PRIVATE_KEY_BEGIN, from: 0, text }); begin;) {
    const next = findNext({ pattern: PRIVATE_KEY_BEGIN, from: begin.end, text });
    if (end && end.start < begin.end) end = findNext({ pattern: PRIVATE_KEY_END, from: begin.end, text });
    const isWhole = end !== undefined && (!next || end.start < next.start);
    CUT_PRIVATE_KEY.lastIndex = begin.end;
    const keyEnd = isWhole && end ? end.end : begin.end + (CUT_PRIVATE_KEY.exec(text)?.[0].length ?? 0);
    masked += text.slice(copiedTo, begin.start) + MASK;
    copiedTo = keyEnd;
    begin = next;
  }
  return masked + text.slice(copiedTo);
}

function maskFieldPairs(text: string): string {
  return text.replace(FIELD_PAIR, (whole, opening: string, _quote, name: string, value: string) =>
    isCredentialName(name) && looksOpaque(value, 8) && !isCredentialName(value) ? opening + MASK : whole,
  );
}

function maskInspectedParams(text: string): string {
  return text.replace(INSPECTED_PARAMS, (params) =>
    params.replace(INSPECTED_PARAM, (whole, name: string, value: string) =>
      isSecretParam(name, value) ? `'${name}' => '${MASK}'` : whole,
    ),
  );
}

function maskEncodedFields(text: string): string {
  return text.replace(ENCODED_FIELD, (whole, quote: string, name: string, colon: string, value: string) =>
    value && isCredentialName(name) ? `${quote}${name}${quote}${colon}${quote}${MASK}` : whole,
  );
}

export function redactUrlSecrets(text: string): string {
  if (!text) return text;
  let redacted = text.includes('PRIVATE KEY-----') ? maskPrivateKeys(text) : text;
  const hasEncoding = redacted.includes('%');
  if (hasEncoding || redacted.includes('=') || redacted.includes('\\u003d')) redacted = maskParams(redacted);
  if (redacted.includes(':') || redacted.includes('=')) redacted = maskFields(redacted);
  if (redacted.includes('[')) redacted = maskFieldPairs(redacted);
  if (redacted.includes('URLSearchParams {')) redacted = maskInspectedParams(redacted);
  if (hasEncoding) redacted = maskEncodedFields(redacted);
  return redacted
    .replace(URL_USERINFO, `$1${MASK}$2`)
    .replace(TELEGRAM_BOT_TOKEN_IN_PATH, `bot${MASK}`)
    .replace(CAPABILITY_PATH, `$1${MASK}`)
    .replace(EMAIL_IN_PATH, `$1${MASK}`)
    .replace(OUR_LINK, `$1${MASK}`)
    .replace(AUTH_SCHEME, (whole, scheme: string, gap: string, value: string) => (/\d/.test(value) ? `${scheme}${gap}${MASK}` : whole))
    .replace(PROVIDER_TOKEN, MASK)
    .replace(OUR_KEY, MASK);
}
