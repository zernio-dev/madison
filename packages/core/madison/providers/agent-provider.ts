import { z } from 'zod';
import { MODEL_ID_PATTERN, MODEL_PROVIDERS } from './providers';

/**
 * What madison-agentd says of its model provider (`GET /health`, field `provider`; docs/internals/agent-api.md). It never holds a key, a
 * URL or a line that a program printed. A service from before the field gives none: the page then knows only the choice.
 */
const provider = z.enum(MODEL_PROVIDERS);
const source = z.enum(['settings', 'app']).nullable().catch(null);

const agentProviderSchema = z.object({
  /** The provider that the agent would use: `MADISON_PROVIDER` of its settings wins over the page's choice. */
  chosen: provider.catch('claude'),
  chosenFrom: source,
  /**
   * The one that runs: Claude while the agent cannot run the chosen one. An agent from before `starting` names a choice of the
   * page here already while it checks it, and the one before again if the check fails.
   */
  running: provider.catch('claude'),
  available: z.array(provider).catch(['claude']),
  model: z.string().regex(MODEL_ID_PATTERN).nullable().catch(null),
  modelFrom: source,
  /** The keys of the agent's own settings (`.env`), which win over keys typed in the page. Never their value. */
  keysInSettings: z
    .object({ openai: z.boolean().catch(false), gemini: z.boolean().catch(false), endpoint: z.boolean().catch(false) })
    .catch({ openai: false, gemini: false, endpoint: false }),
  /** Whether a choice of the page can start OpenAI or Gemini; a service from before the field gives none. */
  canSwitch: z.boolean().optional().catch(undefined),
  /** Else why not, in one line of the agent service for the page (the MCP proxy is off, or `.env` chooses the provider). */
  switchNeeds: z.string().max(300).nullable().optional().catch(undefined),
  /** The chosen provider while the agent starts and checks it (`running` is still the one before); null otherwise. */
  starting: provider.nullable().optional().catch(undefined),
  /** One line of the agent when the chosen provider failed its start check (the agent tries again by itself); null otherwise. */
  startFailed: z.string().max(300).nullable().optional().catch(undefined),
});
export type AgentProvider = z.infer<typeof agentProviderSchema>;

/**
 * The sign-in of Codex, from `codex login status`, of which the agent keeps only the kind (the line names a part of the key):
 * `chatgpt` (a ChatGPT plan), `api_key`, `none` (not signed in), `missing` (Codex is not installed in this Madison yet), `unknown`.
 */
export const codexLoginSchema = z.enum(['chatgpt', 'api_key', 'none', 'missing', 'refused', 'unknown']);
export type CodexLogin = z.infer<typeof codexLoginSchema>;

export const agentProviderAnswerSchema = z.object({
  provider: agentProviderSchema.optional().catch(undefined),
  codexLogin: codexLoginSchema.optional().catch(undefined),
  /** With `codexLogin: 'refused'`: the ChatGPT sign-in, or the API key that `codex login` saved. */
  codexLoginRefused: z.enum(['chatgpt', 'api_key']).optional().catch(undefined),
  /** Codex refused the API key it uses (OPENAI_API_KEY, a typed key, or the endpoint's). */
  codexKeyRefused: z.literal(true).optional().catch(undefined),
  /** Codex goes to a custom endpoint (true only, while Codex is started). */
  codexEndpoint: z.literal(true).optional().catch(undefined),
  /** Where the key that Codex sends comes from, while Codex is started: null for none. */
  codexKey: z.enum(['settings', 'app']).nullable().optional().catch(undefined),
  /** Where the key of Gemini comes from, while Gemini is started: null for none. */
  geminiKey: z.enum(['settings', 'app']).nullable().optional().catch(undefined),
});

/** What the agent says of the Codex sign-in for the page: the kind, and what Codex refused; and whether it has a key for Gemini. */
export type AgentCodexState = {
  codexLogin: CodexLogin | null;
  codexLoginRefused: 'chatgpt' | 'api_key' | null;
  codexKeyRefused: boolean;
  /** True when the agent says that Codex goes to a custom endpoint; null when it does not say. */
  codexEndpoint: true | null;
  /** True when the agent says that Codex sends no key (`codexKey: null`), false when it sends one, null when it does not say. */
  codexSendsNoKey: boolean | null;
  /** The same of Gemini (`geminiKey`). */
  geminiSendsNoKey: boolean | null;
};

/** The hosts of OpenAI's own sign-in page: the only links that the page shows for a device sign-in. */
const OPENAI_LINK_HOST = /^(?:[a-z0-9-]+\.)*(?:openai\.com|chatgpt\.com)$/;
const openAiLink = z
  .string()
  .max(300)
  .refine((link) => {
    if (!URL.canParse(link)) return false;
    const url = new URL(link);
    return url.protocol === 'https:' && OPENAI_LINK_HOST.test(url.hostname) && !url.username && !url.password && !url.port;
  });

/**
 * The device sign-in of Codex that the page starts ("Log in with ChatGPT"; docs/internals/agent-api.md, `/codex-login/device`). While it
 * waits: OpenAI's link and the one-time code, which the person types there. Never a token, and no other line that Codex printed.
 * `failed`: `missing` (no Codex), `no_code` (Codex gave no link and code), `ended` (Codex stopped without a ChatGPT sign-in),
 * `expired` (the code ran out).
 */
export const codexDeviceSignInSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('idle') }),
  z.object({
    state: z.literal('waiting'),
    url: openAiLink,
    code: z.string().regex(/^[A-Z0-9]{4,8}(?:-[A-Z0-9]{4,8}){1,3}$/),
    expiresAt: z.iso.datetime(),
  }),
  z.object({ state: z.literal('signed_in') }),
  z.object({ state: z.literal('failed'), reason: z.enum(['missing', 'no_code', 'ended', 'expired']).catch('ended') }),
]);
export type CodexDeviceSignIn = z.infer<typeof codexDeviceSignInSchema>;
