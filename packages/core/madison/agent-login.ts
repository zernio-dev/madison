import { z } from 'zod';
import { agentFetch, type AgentEndpoint } from './agent-transport';

/** What madison-agentd says of its Claude login (docs/internals/agent-api.md, Health). It never holds a value, a path or a host. */
export const agentLoginSchema = z.object({
  state: z.enum(['ok', 'needed', 'unknown']),
  setup: z.enum(['computer', 'docker']).catch('computer'),
  kind: z.enum(['login', 'token', 'api_key', 'cloud', 'other']).nullable().catch(null),
  /** The name of the setting that holds the credential, when it is one. */
  setting: z.enum(['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']).nullable().catch(null),
  /** The subscription, only when Claude Code names one. */
  plan: z.string().max(40).optional().catch(undefined),
  /**
   * Where the agent's Claude login comes from, never its value: `settings` (its own environment, `.env`: it wins over a key typed
   * in the page), `app` (the Anthropic API key typed in the page), or null (none). Missing from a service from before the field.
   */
  loginSource: z.enum(['settings', 'app']).nullish().catch(undefined),
  /** With `ok`: Claude answered with this login; false when only its status says so. Missing from a service from before the field. */
  proven: z.boolean().optional().catch(undefined),
});
export type AgentLogin = z.infer<typeof agentLoginSchema>;

/** The hosts of Anthropic's own login page: the only links that the page opens for a Claude login. */
const ANTHROPIC_LINK_HOST = /^(?:[a-z0-9-]+\.)*(?:claude\.ai|claude\.com|anthropic\.com)$/;
const anthropicLink = z
  .string()
  .max(4_000)
  .refine((link) => {
    if (!URL.canParse(link)) return false;
    const url = new URL(link);
    return url.protocol === 'https:' && ANTHROPIC_LINK_HOST.test(url.hostname) && !url.username && !url.password && !url.port;
  });

/**
 * The Claude login that the page starts ("Use your Claude subscription"; docs/user/claude-login.md): Claude Code's own `claude auth login`,
 * in the login container (apps/server/src/claude-sign-in.ts). While it waits: the program's link to Anthropic. Never a code or a token.
 * `failed`: `missing` (no Claude Code), `no_link` (the program gave no link), `refused` (the person or Anthropic said no), `expired`
 * (the time ran out), `ended` (any other end).
 */
export const claudeSignInSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('idle') }),
  z.object({ state: z.literal('waiting'), url: anthropicLink, expiresAt: z.iso.datetime() }),
  z.object({ state: z.literal('signed_in') }),
  z.object({ state: z.literal('failed'), reason: z.enum(['missing', 'no_link', 'refused', 'expired', 'ended']).catch('ended') }),
]);
export type ClaudeSignInState = z.infer<typeof claudeSignInSchema>;

/** The answer of `GET /health` and `POST /login/check`. A service from before the login check gives no `login`. */
export const agentLoginAnswerSchema = z.object({ login: agentLoginSchema.optional() });

/**
 * The answer of `POST /login/check?prove=1`: what one short message to Claude showed. `unclear`: no answer in time, or another failure
 * than a refusal. Null: there was no login to try.
 */
export const agentLoginProofSchema = agentLoginAnswerSchema.extend({
  proof: z.enum(['works', 'refused', 'unclear']).nullable().catch('unclear'),
});
export type AgentLoginProof = z.infer<typeof agentLoginProofSchema>['proof'];

/**
 * What `GET /health` says of the runtime and of its login: the provider that runs (`provider.running`), where Codex's API key
 * comes from (`codexKey`: `settings` for `OPENAI_API_KEY` in `.env`, `app` for a key typed in the page, null for none), whether
 * the service's own settings have `OPENAI_API_KEY` (from a service before `codexKey`), and the kind of Codex sign-in
 * (`codexLogin`, from `codex login status`, never its file). On a Gemini install, `geminiKey` says where its key comes from
 * (`settings`, `app`, or null for none). Each is missing from a service from before the field, which is then a Claude install.
 */
export const agentGateSchema = agentLoginAnswerSchema.extend({
  provider: z
    .object({
      running: z.string().optional(),
      keysInSettings: z.object({ openai: z.boolean().optional() }).partial().optional(),
    })
    .partial()
    .optional()
    .catch(undefined),
  codexLogin: z.enum(['chatgpt', 'api_key', 'none', 'missing', 'refused', 'unknown']).optional().catch(undefined),
  codexKey: z.enum(['settings', 'app']).nullable().optional().catch(undefined),
  /** Codex refused the API key it uses (true only): a wrong or revoked key. */
  codexKeyRefused: z.literal(true).optional().catch(undefined),
  /** With `codexLogin: 'refused'`: which login of `codex login` Codex refused. Missing from a service from before the field (ChatGPT). */
  codexLoginRefused: z.enum(['chatgpt', 'api_key']).optional().catch(undefined),
  /** Codex goes to a custom endpoint (true only; never its address). With `codexKey` null, the endpoint has no key. */
  codexEndpoint: z.literal(true).optional().catch(undefined),
  geminiKey: z.enum(['settings', 'app']).nullable().optional().catch(undefined),
});

/** The login that the install's runtime needs, and whether it is missing. */
export type ModelLogin =
  | { runtime: 'claude'; needed: boolean }
  | {
      runtime: 'codex';
      needed: boolean;
      signedIn: boolean;
      how: 'settings_key' | 'app_key' | 'chatgpt' | 'api_key' | null;
      /**
       * What Codex refused, when it refused one: its ChatGPT sign-in (`login`: expired or revoked), the API key that `codex login`
       * saved (`login_key`), or the API key in use (`key`).
       */
      refused?: 'login' | 'login_key' | 'key';
      /** Codex goes to a custom endpoint. */
      endpoint?: true;
      /** The endpoint has no key: every turn fails, and the sign-in of `codex login` is never used for it. */
      endpointKeyMissing?: true;
      /** There is no Codex program to log in with. */
      programMissing?: true;
    }
  | { runtime: 'gemini'; needed: boolean; signedIn: boolean; how: 'settings_key' | 'app_key' | null };

/**
 * Which login the install needs: Claude's on a Claude install, Codex's while Codex runs (`MADISON_PROVIDER=codex` or the page's
 * choice), and a Gemini key while Gemini runs: on those two, nothing new runs on Claude. A Gemini install has no
 * subscription sign-in: it needs `GEMINI_API_KEY` in the settings, or a key typed in the page (`geminiKey`). A Gemini service
 * from before `geminiKey` ran titles, jobs and drafts on Claude, so the Claude rule stays for it. Codex needs an API key (`OPENAI_API_KEY` in the service's settings, or one typed in the page), or a
 * sign-in of `codex login` (ChatGPT or a key of its own). Only a clear answer holds work back: an unknown Codex sign-in does not,
 * as an unknown Claude login does not. A service from before `codexKey` counts only the key of its settings. `codexLogin: 'refused'`
 * (Codex refused the login that `codex login status` still names: an expired or revoked ChatGPT sign-in, or the key that it saved,
 * as `codexLoginRefused` says) is a sign-in needed when no key wins over it; `codexKeyRefused` (Codex refused the key in use) is
 * one too, and so is a custom endpoint with no key (`codexEndpoint` with `codexKey` null), where every turn fails.
 */
export function modelLoginOf(answer: z.infer<typeof agentGateSchema>): ModelLogin {
  if (answer.provider?.running === 'gemini' && answer.geminiKey !== undefined) {
    const how = answer.geminiKey === 'settings' ? 'settings_key' : answer.geminiKey === 'app' ? 'app_key' : null;
    return { runtime: 'gemini', needed: how === null, signedIn: how !== null, how };
  }
  if (answer.provider?.running !== 'codex') return { runtime: 'claude', needed: answer.login?.state === 'needed' };
  const key =
    answer.codexKey === undefined
      ? answer.provider.keysInSettings?.openai
        ? 'settings_key'
        : null
      : answer.codexKey === 'settings'
        ? 'settings_key'
        : answer.codexKey === 'app'
          ? 'app_key'
          : null;
  const endpoint = answer.codexEndpoint === true;
  // An endpoint with no key: Codex sends it no key, and never falls back to the sign-in of `codex login`.
  const endpointKeyMissing = endpoint && answer.codexKey === null;
  const how =
    key ?? (!endpointKeyMissing && (answer.codexLogin === 'chatgpt' || answer.codexLogin === 'api_key') ? answer.codexLogin : null);
  const keyRefused = key !== null && answer.codexKeyRefused === true;
  const loginRefused = key === null && !endpointKeyMissing && answer.codexLogin === 'refused';
  const needed =
    keyRefused ||
    endpointKeyMissing ||
    (how === null && (answer.codexLogin === 'none' || answer.codexLogin === 'missing' || answer.codexLogin === 'refused'));
  const refused = keyRefused ? 'key' : loginRefused ? (answer.codexLoginRefused === 'api_key' ? 'login_key' : 'login') : null;
  return {
    runtime: 'codex',
    needed,
    signedIn: how !== null && !keyRefused,
    how,
    ...(refused ? { refused } : {}),
    ...(endpoint ? { endpoint: true as const } : {}),
    ...(endpointKeyMissing ? { endpointKeyMissing: true as const } : {}),
    ...(needed && how === null && answer.codexLogin === 'missing' ? { programMissing: true as const } : {}),
  };
}

/** The `error` event of a turn that Claude Code refused for its login. */
export const LOGIN_NEEDED = 'login_needed';

const HEALTH_TIMEOUT_MS = 10_000;

/** The login that the agent service reports. Null when it does not answer, or not clearly. */
export async function readAgentLogin(
  agent: AgentEndpoint,
  limitMs = HEALTH_TIMEOUT_MS,
): Promise<{ claude: AgentLogin | null; model: ModelLogin } | null> {
  try {
    const response = await agentFetch(agent, { path: '/health', signal: AbortSignal.timeout(limitMs) });
    if (!response.ok) return null;
    const parsed = agentGateSchema.safeParse(await response.json());
    return parsed.success ? { claude: parsed.data.login ?? null, model: modelLoginOf(parsed.data) } : null;
  } catch {
    return null;
  }
}

/**
 * Whether unattended work must wait for a login: Claude's on a Claude install, Codex's on a Codex install (`modelLoginOf`). Only
 * a clear "needed" holds it back: a service that does not answer, or an older one, is treated as before, so the request itself
 * shows what is wrong.
 */
export const agentNeedsLogin = async (agent: AgentEndpoint): Promise<boolean> => (await readAgentLogin(agent))?.model.needed ?? false;
