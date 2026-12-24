/**
 * An error of a model provider (Anthropic, OpenAI, Google) or of its CLI, in Madison's words. The provider's text only decides which text
 * the person gets. It is never shown: it can hold request ids, addresses, parts of the prompt or a key.
 */
export type ModelErrorKind =
  | 'key'
  | 'login'
  | 'no-key'
  | 'plan'
  | 'credit'
  | 'limit'
  | 'no-quota'
  | 'day'
  | 'busy'
  | 'overloaded'
  | 'down'
  | 'too-long'
  | 'model'
  | 'feature'
  | 'place'
  | 'request'
  | 'other';

export interface ModelErrorSignal {
  /** The HTTP status that the provider answered, when the CLI gives it on its own. */
  status?: number | null;
  /** The CLI's or the provider's word for the error, such as `authentication_error`. */
  type?: string | null;
  /** The raw text. */
  text?: string | null;
}

/** An error says what it is at its start, and a pattern on a very long text is slow. */
const READ_CHARS = 4_000;
const STATUS_IN_TEXT = /(?:API Error:?|status(?: code)?:?|"code":|HTTP)\s*\(?(\d{3})\b/i;
/** Anthropic's refusal of a feature that is off for the whole organization, with the names of the features in its API. */
const REFUSED_FEATURES = /requested features are not available for HIPAA-configured organizations: ([\w, -]{1,300})/i;
/** The provider's own word that it has too much to do now. */
const OVERLOADED = /overloaded|high demand/i;
/** OpenAI's words for a schema of Madison that it does not take: the same request is refused each time, with any key. */
const REFUSED_REQUEST = /invalid_json_schema|invalid_function_parameters|invalid schema for (?:response_format|function)/i;
const BY_WORDS: readonly (readonly [ModelErrorKind, RegExp])[] = [
  // A login on Claude or ChatGPT has a plan with limits of its own; a key has none.
  ['plan', /hit your [\w -]{0,20}limit|(?:claude|chatgpt)[\w -]{0,20} usage limit|out of extra usage|hit your team's shared budget/i],
  ['credit', /credit balance|credit_balance_exhausted|prepayment credits? (?:are|is) depleted/i],
  // OpenAI names the billing page also when the calls only came too fast, and says it of the limit of a day in the same words.
  ['day', /rate limit reached.{0,300}(?:per day|\b[RT]PD\b)/is],
  ['busy', /rate limit reached/i],
  // The provider names a limit of the account, and not which one: the credit, a budget or a quota.
  ['limit', /insufficient_quota|billing|spend(?:ing)?[ _](?:cap|limit)|usage limit|quota exceeded|exceeded your current quota/i],
  ['place', /unsupported_country|(?:country|region|location)[\w ,]{0,30} (?:is )?not supported/i],
  ['no-key', /no API key for|API key, and there is none/i],
  ['login', /oauth token|not (?:signed|logged) in|no working login/i],
  [
    'key',
    /authentication|unauthorized|api[_ ]key[_ ](?:invalid|not valid)|(?:invalid|incorrect) (?:x-)?api[- ]key|permission_(?:error|denied)|refused the key|not scoped to a workspace/i,
  ],
  ['feature', REFUSED_FEATURES],
  ['too-long', /prompt is too long|request_too_large|context[_ ](?:length|window)|maximum context|input token count/i],
  [
    'model',
    /model[_ ]not[_ ]found|not_found_error|(?:model |models\/)\S+ (?:does not exist|is not found|not found)|not have access to (?:the )?model/i,
  ],
  ['busy', /rate[_ ]limit|too many requests|resource_exhausted/i],
  ['overloaded', OVERLOADED],
  [
    'down',
    /server_error|api_error|unavailable|timed? ?out|stream disconnected|connection (?:error|refused|reset|closed)|fetch failed|econn|enotfound/i,
  ],
];
/** What the words say better than the status: a spent account is a 429 at OpenAI and a 400 at Anthropic, and a 401 has a login or a key. */
const BEFORE_STATUS: ReadonlySet<ModelErrorKind> = new Set(['plan', 'credit', 'day', 'limit', 'place', 'no-key', 'login', 'overloaded']);

/** A longer time to wait is no short moment: the Gemini CLI gives up on it too. */
const SHORT_WAIT_SECONDS = 300;

/**
 * Google answers each of its limits with the same status and the same first words. What follows says which one it is: a limit of 0 is a
 * model that the key has no quota for, another one is the limit of a day, and a short time to wait means too many calls at once. The day is
 * in the words of the Gemini CLI, or in Google's name of the limit. Null when the text says none of them: then nobody guesses.
 */
function quotaKind(words: string): ModelErrorKind | null {
  if (!/quota/i.test(words)) return null;
  if (/limit:\s*0(?!\d|\.\d)/i.test(words)) return 'no-quota';
  if (/daily quota|PerDay/i.test(words)) return 'day';
  const [, wait, unit] = /retry (?:in|after) (\d{1,9}(?:\.\d{1,12})?)(ms|s)\b/i.exec(words) ?? [];
  if (!wait) return null;
  return Number(wait) / (unit!.toLowerCase() === 'ms' ? 1000 : 1) <= SHORT_WAIT_SECONDS ? 'busy' : null;
}

function byStatus(status: number): ModelErrorKind | null {
  if (status === 401) return 'key';
  if (status === 402) return 'limit';
  if (status === 404) return 'model';
  if (status === 413) return 'too-long';
  return status >= 500 ? 'down' : null;
}

/** The features that Anthropic refused for the whole organization; none for any other error. */
const refusedFeatures = (text: string): string[] =>
  (REFUSED_FEATURES.exec(text.slice(0, READ_CHARS))?.[1] ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);

/**
 * Claude Code sends this field with each call, and works without it. A refusal of this one alone is no reason to fail: the same call goes
 * once more without it. With another feature beside it, a new try would be refused too.
 */
export const CONTEXT_MANAGEMENT = 'context_management';
export const refusesOnlyContextManagement = (text: string): boolean => {
  const names = refusedFeatures(text);
  return names.length === 1 && names[0] === CONTEXT_MANAGEMENT;
};

export function modelErrorKind({ status, type, text }: ModelErrorSignal): ModelErrorKind {
  const words = `${type ?? ''} ${text ?? ''}`.slice(0, READ_CHARS);
  // Before all else: the refusal can name a part of the request, and that name can be any word.
  if (REFUSED_REQUEST.test(words)) return 'request';
  const quota = quotaKind(words);
  if (quota) return quota;
  const said = BY_WORDS.find(([, pattern]) => pattern.test(words))?.[0];
  if (said && BEFORE_STATUS.has(said)) return said;
  const code = status ?? Number(STATUS_IN_TEXT.exec(words)?.[1] ?? 0);
  // A 403 alone does not say what the provider refused: the key, a right of it, the model or the account.
  if (code === 403) return said && said !== 'down' ? said : 'limit';
  // A 429 alone does not say whether the calls came too fast or the account is spent.
  return byStatus(code) ?? said ?? (code === 429 ? 'limit' : 'other');
}

export type ModelProviderName = 'claude' | 'codex' | 'gemini';

/** The company, as a person knows it. */
const COMPANY: Record<ModelProviderName, string> = { claude: 'Anthropic', codex: 'OpenAI', gemini: 'Google' };
export const companyOf = (provider: ModelProviderName): string => COMPANY[provider];
/** The plan of a login. Gemini has none here: Madison works with a key of it. */
const PLAN: Record<ModelProviderName, string> = { claude: 'Claude', codex: 'ChatGPT', gemini: 'Google' };

/** The name of its key, as Settings has it. */
const KEY_NAME: Record<ModelProviderName, string> = { claude: 'Anthropic', codex: 'OpenAI', gemini: 'Gemini' };

/** No key of this provider: every place that finds it says it in these words. */
export const noKeyText = (provider: ModelProviderName): string =>
  `Madison has no ${KEY_NAME[provider]} API key yet. The owner can add it in Settings.`;

/**
 * A text of this file, for a reader who is the owner: it names their key and what to do, not who can do it. `at` is where they read it:
 * `page` sends them to Settings, `key` has a button that changes the key, and in the `setup` Settings is closed and a button offers the
 * providers with their keys.
 */
export function ownerText(text: string, { at = 'page' }: { at?: 'page' | 'key' | 'setup' } = {}): string {
  const own = text
    .replace('the key that Madison uses', 'your key')
    .replace(/, or the owner can /g, ', or ')
    .replace(/\bThe owner can (\w)/g, (_, first: string) => first.toUpperCase());
  if (at === 'page') return own;
  const beside = own.replace(/\b(Change it|Add it|Log in again) in Settings\./, '$1.');
  if (at === 'key') return beside;
  return beside
    .replace('use an API key in Settings', 'choose another provider')
    .replace(/\b([Cc])hoose another (?:model|one|provider) in Settings\b/, '$1hoose another provider')
    .replace('or another provider, in Settings', 'or another provider')
    .replace('The person who runs Madison checks it in Settings', 'Check it');
}

/** What an owner can change so that the next try works: the key or login, or the model. Null when only time, the provider or nobody can. */
export function modelErrorFix(kind: unknown): 'key' | 'model' | null {
  if (kind === 'key' || kind === 'login' || kind === 'no-key' || kind === 'plan' || kind === 'feature') return 'key';
  return kind === 'no-quota' || kind === 'day' || kind === 'model' || kind === 'place' ? 'model' : null;
}

/**
 * What the person reads: what happened, whose side it is on and what to do. A reason is named only when the provider's answer proves it. A
 * chat is shared, so the text says who can fix it: the owner in Settings. `run` is what failed: a chat's turn or a draft of a form, which the
 * person can try again, or a job, which is over: a later check may ask for another one, but no text promises it.
 */
export function modelErrorText({
  provider,
  kind,
  run,
}: {
  provider: ModelProviderName;
  kind: ModelErrorKind;
  run: 'chat' | 'job' | 'draft';
}): string {
  const company = COMPANY[provider];
  const later = ' Later checks run as planned.';
  const over = run === 'job' ? later : '';
  switch (kind) {
    case 'key':
      return `${company} refused the key that Madison uses. The owner can change it in Settings.${over}`;
    case 'login':
      return `${company} refused Madison's login. The owner can log in again in Settings.${over}`;
    case 'no-key':
      return `${noKeyText(provider)}${over}`;
    case 'plan':
      return `Your ${PLAN[provider]} plan reached its limit. Wait until ${company} resets it, or the owner can use an API key in Settings.${over}`;
    case 'credit':
      return `Your ${company} account has no credit left. The owner can add credit at ${company}.${over}`;
    case 'limit':
      return `${company} refused this request. The owner can check the key, its quota and its billing at ${company}.${over}`;
    case 'no-quota':
      return `Your ${company} key cannot use this model for free. The owner can choose another model in Settings, or turn on billing at ${company}.${over}`;
    case 'day':
      return `Your ${company} key has used all its calls to this model for today. Wait until ${company}'s limit starts again, or the owner can choose another model in Settings.${over}`;
    case 'overloaded':
      // Google says it of one model, the others of all.
      if (provider === 'gemini')
        return `Google is busy with this model.${run === 'job' ? later : ' Try again in a minute, or the owner can choose another model in Settings.'}`;
      return `${company} is busy now. This is not a problem with your key or with Madison${run === 'job' ? '.' : ': try again in a few minutes.'}${over}`;
    case 'busy':
      return `${company} got too many calls from your key in a short time.${run === 'job' ? later : ' Wait a minute, then try again.'}`;
    case 'down':
      return `${company} did not answer.${run === 'job' ? later : ' Try again in a minute.'}`;
    case 'too-long':
      return run === 'chat'
        ? 'This chat is too long for the model. Start a new chat and ask again there.'
        : 'There was more data than the model reads at once.';
    case 'model':
      return `${company} does not offer the chosen model to your key. The owner can choose another one in Settings.${over}`;
    case 'feature':
      return `Your ${company} organization does not allow a feature that Madison needs. The owner can use a key of another organization, or another provider, in Settings.${over}`;
    case 'place':
      return `${company} does not offer its API where this Madison runs. The owner can choose another provider in Settings${run === 'chat' ? ', for new chats' : ''}.${over}`;
    case 'request':
      return `${company} refused Madison's request. This is a fault in Madison, not in your key or account.`;
    case 'other':
      return run === 'chat'
        ? 'This answer is not finished, and Madison does not know why. Try again. If it fails again, start a new chat.'
        : `Madison stopped before she finished, and she does not know why.${over || ' Try again.'}`;
  }
}
