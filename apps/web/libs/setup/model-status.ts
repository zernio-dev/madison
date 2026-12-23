import { z } from 'zod';

import { getDb } from '@madison/core/db';
import { readAgentCodexSignIn, readAgentLogin, readAgentProvider, readModelChoice, readProviderKeyStatus } from '@madison/core/madison';
import { PROVIDER_KEYS } from '@madison/core/madison/providers/providers';

/** The name of a provider key in a route's path. */
export const keyParamsSchema = z.object({ name: z.enum(PROVIDER_KEYS) });

/**
 * What the page may know of the model provider (`api/setup/model`): the choice, each key's source and last 4 characters, what the
 * agent says (the provider that runs, the ones it can run, the keys of its `.env`, the Codex sign-in and its command), and how
 * Madison runs. Never a key. An agent that does not answer gives null there: the page then shows the choice only.
 */
export async function readModelStatus() {
  const [{ choice, stored, canStore }, openai, gemini, endpoint, agent, login, codex] = await Promise.all([
    readModelChoice(getDb),
    readProviderKeyStatus(getDb, 'openai'),
    readProviderKeyStatus(getDb, 'gemini'),
    readProviderKeyStatus(getDb, 'endpoint'),
    readAgentProvider().catch(() => ({
      provider: null,
      codexLogin: null,
      codexLoginRefused: null,
      codexKeyRefused: false,
      codexEndpoint: null,
      codexSendsNoKey: null,
      geminiSendsNoKey: null,
    })),
    readAgentLogin().catch(() => null),
    readAgentCodexSignIn().catch(() => null),
  ]);
  return {
    choice,
    stored,
    canStore,
    keys: { openai, gemini, endpoint },
    agent: agent.provider,
    codexLogin: codex?.codexLogin ?? agent.codexLogin,
    /** While the login of `codex login` is refused: its ChatGPT sign-in, or the API key that it saved. */
    codexLoginRefused: (codex?.codexLogin ?? agent.codexLogin) === 'refused' ? agent.codexLoginRefused : null,
    /** Codex refused the API key it uses (in .env, typed here, or the endpoint's). */
    codexKeyRefused: agent.codexKeyRefused,
    /** Codex goes to a custom endpoint, as the agent says (null: it does not say, so the page judges from the choice). */
    codexEndpoint: agent.codexEndpoint,
    /** Codex sends no key, as the agent says (null: it does not say, so the page judges from the stored keys). */
    codexSendsNoKey: agent.codexSendsNoKey,
    /** Gemini has no key, as the agent says (null: it does not say). */
    geminiSendsNoKey: agent.geminiSendsNoKey,
    /** The command that signs Codex in, as the agent service runs it (its CODEX_HOME and user). */
    codexSignIn: codex?.signInCommand ?? null,
    setup: login?.setup ?? null,
  };
}
export type ModelStatus = Awaited<ReturnType<typeof readModelStatus>>;
