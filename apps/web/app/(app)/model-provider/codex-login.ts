import type { ModelStatus } from './model-api';

/**
 * What Codex answers with, as the page knows it: a key of OpenAI or of the custom endpoint, the ChatGPT login, or the key that `codex login`
 * saved. `unknown`: the agent says nothing now, and the page has no key. The fields of the panel and the row of Settings both read it from
 * here, so they never say two things.
 */
export type CodexUses = 'openai' | 'endpoint' | 'chatgpt' | 'codex_login' | 'unknown';

export function codexLoginOf(model: ModelStatus) {
  const { agent, keys, choice } = model;
  const envKey = Boolean(agent?.keysInSettings.openai);
  const envEndpoint = Boolean(agent?.keysInSettings.endpoint);
  // A key or an endpoint, here or in .env: Codex uses it before a ChatGPT sign-in.
  const hasKey = keys.openai.source === 'stored' || Boolean(choice.endpointUrl) || envKey || envEndpoint;
  // Where Codex sends its key: as the agent says; else an endpoint of .env, or one of the page that OPENAI_API_KEY of .env does
  // not override (codex-keys.ts).
  const onEndpoint = model.codexEndpoint ?? (envEndpoint || (Boolean(choice.endpointUrl) && !envKey));
  // An endpoint with no key is refused on each turn too. One of the page: its own section asks for the key, so no line says a key
  // was refused. One of .env (OPENAI_BASE_URL): the page has no field for its key, so a line says where it goes.
  // Whether Codex sends no key: as the agent says (a key stored for another address than the one Codex goes to is not sent); else
  // from the keys of the page and of .env.
  const sendsNoKey = model.codexSendsNoKey ?? (keys.endpoint.source === 'none' && !envKey);
  const endpointKeyless = onEndpoint && sendsNoKey;
  const envEndpointKeyless = model.codexKeyRefused && endpointKeyless && envEndpoint;
  const keyRefused = model.codexKeyRefused && !endpointKeyless;
  // A refused key that `codex login` saved is no ChatGPT sign-in that expired.
  const loginKeyRefused = model.codexLogin === 'refused' && model.codexLoginRefused === 'api_key';
  // The subscription is open under the key field when Codex has no key and its ChatGPT sign-in is what it uses, or ran out
  // (`refused`: the person signs in again there).
  const onChatGpt = model.codexLogin === 'chatgpt' || (model.codexLogin === 'refused' && !loginKeyRefused);
  const uses: CodexUses = onEndpoint
    ? 'endpoint'
    : hasKey
      ? 'openai'
      : onChatGpt
        ? 'chatgpt'
        : model.codexLogin === 'api_key' || loginKeyRefused
          ? 'codex_login'
          : agent || keys.openai.source === 'unreadable'
            ? 'openai'
            : 'unknown';
  return { uses, envKey, hasKey, onEndpoint, endpointKeyless, envEndpointKeyless, keyRefused, loginKeyRefused, onChatGpt };
}
