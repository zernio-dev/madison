import { installKind } from '@madison/core/madison/install-mode';

type Env = Record<string, string | undefined>;

/**
 * The Crisp website id of the support chat, or null when there is no chat. Both are needed: the cloud (`installKind`) and
 * `CRISP_WEBSITE_ID`. A self-hosted install never loads Crisp, also when somebody sets an id there: its people are not the
 * hosted service's, and their names and emails stay with them.
 */
export function supportChatId(env: Env = process.env): string | null {
  return (installKind(env) === 'cloud' && env.CRISP_WEBSITE_ID?.trim()) || null;
}
