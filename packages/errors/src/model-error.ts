/**
 * An error of a model provider (Anthropic, OpenAI, Google) or of its CLI, in Madison's words. The provider's text only decides which text
 * the person gets. It is never shown: it can hold request ids, addresses, parts of the prompt or a key.
 */
export type ModelErrorKind = 'key' | 'credit' | 'busy' | 'down' | 'too-long' | 'model' | 'feature' | 'other';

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
const BY_WORDS: readonly (readonly [ModelErrorKind, RegExp])[] = [
  [
    'credit',
    /credit balance|insufficient_quota|billing|usage limit|hit your [\w -]{0,20}limit|quota exceeded|exceeded your current quota/i,
  ],
  [
    'key',
    /authentication|unauthorized|api[_ ]key[_ ](?:invalid|not valid)|(?:invalid|incorrect) (?:x-)?api[- ]key|permission_(?:error|denied)|oauth token|not (?:signed|logged) in|refused the key|no working login|no API key for|API key, and there is none|not scoped to a workspace/i,
  ],
  ['feature', REFUSED_FEATURES],
  ['too-long', /prompt is too long|request_too_large|context[_ ](?:length|window)|maximum context|input token count/i],
  ['model', /model[_ ]not[_ ]found|not_found_error|(?:model |models\/)\S+ (?:does not exist|is not found|not found)/i],
  ['busy', /rate[_ ]limit|too many requests|resource_exhausted/i],
  [
    'down',
    /overloaded|server_error|api_error|unavailable|timed? ?out|stream disconnected|connection (?:error|refused|reset|closed)|fetch failed|econn|enotfound/i,
  ],
];

function byStatus(status: number): ModelErrorKind | null {
  if (status === 401 || status === 403) return 'key';
  if (status === 402) return 'credit';
  if (status === 404) return 'model';
  if (status === 413) return 'too-long';
  if (status === 429) return 'busy';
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
  // The words first for a limit: a spent account is a 429 at OpenAI and a 400 at Anthropic.
  if (BY_WORDS[0]![1].test(words)) return 'credit';
  const code = status ?? Number(STATUS_IN_TEXT.exec(words)?.[1] ?? 0);
  return byStatus(code) ?? BY_WORDS.find(([, pattern]) => pattern.test(words))?.[0] ?? 'other';
}

export type ModelProviderName = 'claude' | 'codex' | 'gemini';

/** The company, as a person knows it. */
const COMPANY: Record<ModelProviderName, string> = { claude: 'Anthropic', codex: 'OpenAI', gemini: 'Google' };

/**
 * What the person reads. A chat is shared, so the text says who can fix it: the owner in Settings. `run` is what failed: a chat's turn, which
 * the person sends again, a job, which is over: a later check may ask for another one, but no text promises it, or a draft of a form.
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
  const again = { chat: ' Then send your message again.', job: ' Later checks run as planned.', draft: '' }[run];
  switch (kind) {
    case 'key':
      return `${company} did not accept Madison's key or login. The owner can check it in Settings.${again}`;
    case 'credit':
      return `Madison's ${company} account reached its limit or has no credit left. Wait until the limit resets, or the owner can add credit or raise the limit at ${company}.${again}`;
    case 'busy':
      return `${company} gets too many requests from this account now.${run === 'chat' ? ' Wait a minute, then send your message again.' : again}`;
    case 'down':
      return `${company} did not answer.${run === 'chat' ? ' Wait a minute, then send your message again.' : again}`;
    case 'too-long':
      return run === 'chat'
        ? 'This chat is too long for the model. Start a new chat and ask again there.'
        : 'There was more data than the model reads at once.';
    case 'model':
      return `${company} does not offer the chosen model to this account. The owner can choose another model in Settings.${again}`;
    case 'feature':
      return `Your ${company} organization does not allow a feature that Madison needs. The owner can use a key of another organization, or choose another model provider in Settings.${again}`;
    case 'other':
      return run === 'chat'
        ? 'Madison could not finish this answer. Send your message again. If it fails again, start a new chat.'
        : `Madison stopped before she finished.${again}`;
  }
}
