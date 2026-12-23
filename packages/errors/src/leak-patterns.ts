/**
 * What a person must never read in an error: the one list for the leak tests of every app and for the browser suite. A test gives it the
 * text that reached the browser. It repairs no text: `relayed-text.ts` drops a whole sentence of another service that has one of these.
 */
const LEAKS: readonly (readonly [name: string, pattern: RegExp])[] = [
  [
    'API key or token',
    /\b(?:sk|pk|rk|zrk|xai|gsk|ghp|gho|ghs|ghu|ghr)[-_][\w-]{12,}|\bgithub_pat_\w{12,}|\bAIza[\w-]{12,}|\bAQ\.[\w-]{12,}|\bAKIA[A-Z0-9]{12,}/,
  ],
  ['bearer token', /\bBearer\s+(?!token\b)[\w.~+/=-]{8,}/i],
  ['signed token', /\beyJ[\w-]{8,}\.[\w-]{4,}/],
  ['private key', /PRIVATE KEY-----/],
  ['email', /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/],
  ['database address', /\b(?:postgres(?:ql)?|mysql|redis):\/\//i],
  ['internal address', /\b(?:https?|wss?):\/\/(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|[a-z][\w-]*)(?=[:/\s]|$)/i],
  ['internal host', /\b[\w-]+(?:\.[\w-]+)*\.(?:internal|local|svc|lan)\b/i],
  ['address and port', /\b(?:localhost|\d{1,3}(?:\.\d{1,3}){3}):\d{2,5}\b/],
  [
    'SQL',
    /\bselect\s+(?:"|\*|count\()[\s\S]{0,2000}?\bfrom\s+"?\w|\binsert\s+into\s+"?\w|\bupdate\s+"\w+"\s+set\b|\bdelete\s+from\s+"?\w|\bFailed query:/i,
  ],
  ['database table', /\bmadison_[a-z]+(?:_[a-z]+)*\b/],
  [
    'file path',
    /(?<![\w.])\/(?:app\/(?:apps|packages|node_modules)|home|root|data|company|service|usr|opt|etc|var|tmp|workspace|proc)\/[\w.@-]+/,
  ],
  ['stack trace', /\n\s*at\s+(?:async\s+)?[\w.<>$[\] ]*\(?(?:file:|node:|\/)[^\n]*:\d+:\d+/],
  ['environment name', /\b(?:MADISON|ZERNIO|ANTHROPIC|OPENAI|GEMINI|CLAUDE|DATABASE|BETTER_AUTH|CRON)_[A-Z][A-Z_]{2,}\b/],
  ['raw JSON', /\{\s*"(?:type|error|message|code|status|request_id|details)"\s*:/],
  ['system error code', /\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ENOENT|EACCES|EPIPE)\b/],
  ['empty error', /\bError: undefined\b|\[object \w+\]/],
];

/** The kinds of private or raw text in `text`, each with what it found. Empty: the text is safe to show. */
export function leaksIn(text: string): string[] {
  return LEAKS.flatMap(([name, pattern]) => {
    const found = pattern.exec(text)?.[0];
    return found ? [`${name}: ${found.slice(0, 80)}`] : [];
  });
}
