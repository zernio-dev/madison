import { CLOUD_PROVIDERS, type CloudProvider } from './cloud-keys-contract';

/** `details.reason` of a refusal (409) because Madison has no model: nothing was stored or started, and a page can ask for the model. The browser loads this file too. */
export const MODEL_NEEDED = 'model_needed';

/** What the details of a refusal say. `provider`: the one key that helps, for a chat that keeps its provider; null: any model. Undefined: another refusal. */
export function modelNeededOf(details: unknown): { provider: CloudProvider | null } | undefined {
  const { reason, provider } = (details ?? {}) as { reason?: unknown; provider?: unknown };
  if (reason !== MODEL_NEEDED) return undefined;
  return { provider: CLOUD_PROVIDERS.find((id) => id === provider) ?? null };
}
