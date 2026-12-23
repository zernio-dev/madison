import { ApiError } from '@madison/core/api/errors';
import { readAgentBrainText } from '../services/agent-client';
import type { CompanyFile } from './company-files-types';
import { ownFiles } from './own-files';
import { cloudBrainStore, unreachableAs503 } from './read-brain';

/**
 * The text of one file of the Brain page's map, by its id there. In the cloud: the workspace's own file, else Madison's of that name, which
 * is only looked up in the list of own-files.ts. Self-hosted: madison-agentd, which reads only the files of its map. No path goes to a disk here.
 */
export async function readBrainText({ path }: { path: string }): Promise<CompanyFile> {
  const store = await cloudBrainStore();
  if (!store) return unreachableAs503(() => readAgentBrainText({ path }));
  try {
    return await store.file(path);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error;
    const content = (await ownFiles()).get(path);
    if (content === undefined) throw error;
    return { kind: 'text', path, size: new TextEncoder().encode(content).length, markdown: true, content };
  }
}
