import { z } from 'zod';

const SYSTEM_ONE_URL = 'https://api.typesafe.ai/v1/systemone';

// The vendor's model id, pinned to a version and not its `-latest` alias: every threshold a caller applies was measured on
// this version, and the alias would move them without a deploy.
export const CLASSIFIER_MODEL = 'jev-1.13.0';

const DEFAULT_TIMEOUT_MS = 3000;

interface ClassifierLog {
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
}

/** The key and the logger a call uses: the app's come from its env, a runtime with no `process.env` passes its own. */
export interface ClassifierTransport {
  apiKey: string | undefined;
  log: ClassifierLog;
}

export interface ClassifierCallOptions {
  state: string;
  purpose: string;
  timeoutMs?: number;
}

function postQuestions({
  apiKey,
  state,
  questions,
  timeoutMs,
}: {
  apiKey: string;
  state: string;
  questions: Record<string, Record<string, unknown>>;
  timeoutMs: number;
}): Promise<Response> {
  return fetch(SYSTEM_ONE_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: CLASSIFIER_MODEL, state, questions }),
    signal: AbortSignal.timeout(timeoutMs),
  });
}

async function readAnswers<Answer>({
  response,
  ids,
  answerSchema,
}: {
  response: Response;
  ids: string[];
  answerSchema: z.ZodType<Answer>;
}): Promise<{ answers: Record<string, Answer>; inputTokens: number } | null> {
  const parsed = z
    .object({ answers: z.record(z.string(), answerSchema), usage: z.object({ input_tokens: z.number() }) })
    .safeParse(await response.json());
  if (!parsed.success || ids.some((id) => !(id in parsed.data.answers))) return null;
  return { answers: parsed.data.answers, inputTokens: parsed.data.usage.input_tokens };
}

/**
 * One System One request. Resolves to each question's validated answer, or to
 * null when any answer is missing or off-contract, the key is unset, or the
 * call fails. Never rejects.
 */
export async function requestSystemOne<Answer>({
  apiKey,
  log,
  state,
  purpose,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  questions,
  answerSchema,
}: ClassifierTransport &
  ClassifierCallOptions & {
    questions: Record<string, Record<string, unknown>>;
    answerSchema: z.ZodType<Answer>;
  }): Promise<Record<string, Answer> | null> {
  if (!apiKey) return null;

  const ids = Object.keys(questions);
  const startedAt = Date.now();

  try {
    const response = await postQuestions({ apiKey, state, questions, timeoutMs });
    if (!response.ok) {
      log.warn('[classifier] request failed', { purpose, status: response.status });
      return null;
    }

    const result = await readAnswers({ response, ids, answerSchema });
    if (!result) {
      log.warn('[classifier] request failed', { purpose, reason: 'off-contract response' });
      return null;
    }

    log.info('[classifier] answered', {
      purpose,
      questions: ids.length,
      inputTokens: result.inputTokens,
      latencyMs: Date.now() - startedAt,
    });
    return result.answers;
  } catch (error) {
    log.warn('[classifier] request failed', { purpose, error });
    return null;
  }
}
