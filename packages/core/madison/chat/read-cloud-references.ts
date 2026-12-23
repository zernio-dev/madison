import { assetType } from '../brain/asset-files';
import { brainStore } from '../brain/store';
import { brainMapOf } from '../brain/store/map';
import cloudReferences from './cloud-references.json';
import type { ChatCatalog } from './contract';
import { clip } from './read-cloud-skills';

type References = ChatCatalog['references'];

/** What may follow the at sign, as madison-agentd's (apps/server/src/catalog.ts): a path without spaces. */
const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
/** The most Markdown files that the menu reads for their titles, for each kind, and the bytes of all: it opens with the chat page. */
const MAX_TEXTS = { products: 300, knowledge: 200, assets: 100 };
const READ_BUDGET = 4 * 1024 * 1024;

/** The files of the workspace's own brain, by the rules of madison-agentd's catalog: each product, each knowledge file with a description, and each asset. */
async function ownReferences(): Promise<References> {
  const store = await brainStore();
  if (!store.list || !store.getAtMost) return [];
  const { list, getAtMost } = { list: store.list.bind(store), getAtMost: store.getAtMost.bind(store) };
  const map = await brainMapOf(
    {
      list: async () => {
        const texts = { products: 0, knowledge: 0, assets: 0 };
        const fits = (path: string): boolean => {
          // The index has the titles of the other assets.
          if (path === 'assets/INDEX.md') return true;
          if (!path.endsWith('.md')) return path.startsWith('assets/');
          const kind = path.startsWith('knowledge/products/') ? 'products' : path.startsWith('knowledge/') ? 'knowledge' : 'assets';
          return ++texts[kind] <= MAX_TEXTS[kind];
        };
        return new Map([...(await list())].filter(([path]) => /^(?:knowledge|assets)\//.test(path) && fits(path)));
      },
      getAtMost,
    },
    { readBudget: READ_BUDGET },
  );
  return map.nodes.flatMap(({ ref, kind, title, description, group }) =>
    ref !== null && REFERENCE.test(ref)
      ? [
          {
            ref,
            kind: kind === 'core' ? 'knowledge' : kind,
            title: clip(title),
            description: clip(description),
            group: clip(group),
            mediaType: kind === 'asset' ? (assetType(ref)?.contentType.split(';')[0] ?? null) : null,
          },
        ]
      : [],
  );
}

/**
 * What the `@` menu of a cloud chat offers of the agent's folder: the `skills` of the `/` menu, Madison's own knowledge files
 * (cloud-references.json, made as cloud-skills.json) and the workspace's, which replace one of the same path.
 */
export async function readCloudReferences(skills: ChatCatalog['commands'], onError: (error: unknown) => void): Promise<References> {
  const own = await ownReferences().catch((error: unknown) => {
    onError(error);
    return [];
  });
  const paths = new Set(own.map(({ ref }) => ref));
  return [
    ...(cloudReferences as References).filter(({ ref }) => !paths.has(ref)),
    ...own,
    ...skills
      .filter(({ kind }) => kind === 'skill')
      .map(({ name, title, description }) => ({
        ref: `skills/${name}`,
        kind: 'skill',
        title,
        description,
        group: 'Skills',
        mediaType: null,
      })),
  ].sort((a, b) => a.group.localeCompare(b.group) || a.title.localeCompare(b.title));
}
