import { logger } from '@madison/core/logger';
import { readAgentCatalog } from '../services/agent-client';
import { chatsInCloud } from './agent-backend';
import type { ChatCatalog } from './contract';
import { listRecordReferences } from './list-record-references';
import { readCloudReferences } from './read-cloud-references';
import { readCloudSkills } from './read-cloud-skills';

const NO_AGENT_CATALOG: ChatCatalog = { commands: [], references: [] };

async function cloudCatalog(): Promise<ChatCatalog> {
  const notRead = (error: unknown) =>
    logger.warn("[madison/chat] the workspace's own brain was not read, offering Madison's files only", {
      error: error instanceof Error ? error.message : String(error),
    });
  const commands = await readCloudSkills(notRead);
  return { commands, references: await readCloudReferences(commands, notRead) };
}

/**
 * What a `/` and an `@` in a message to Madison can name: madison-agentd's catalog, then Madison's latest records. The records
 * are read from the app's own tables, so they are still offered while the service cannot be reached.
 */
export async function readChatCatalog({ workspaceId }: { workspaceId: string }): Promise<ChatCatalog> {
  const [agent, records] = await Promise.all([
    // In the cloud there is no madison-agentd: the skills and the files of the brain are read here.
    (chatsInCloud() ? cloudCatalog() : readAgentCatalog()).catch((error: unknown) => {
      logger.warn('[madison/chat] catalog not read from madison-agentd, offering records only', {
        error: error instanceof Error ? error.message : String(error),
      });
      return NO_AGENT_CATALOG;
    }),
    listRecordReferences({ workspaceId }),
  ]);
  return { commands: agent.commands, references: [...agent.references, ...records] };
}
