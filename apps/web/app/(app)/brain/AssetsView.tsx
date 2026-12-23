'use client';

import { useMemo, useState } from 'react';
import { EmptyState } from '@/components/ui/empty-state';
import { FileTextIcon, Image, ImageOff } from '@/components/ui/icons';
import { SearchInput } from '@/components/ui/search-input';
import { cn } from '@/libs/design-system';
import { assetTypeLabel } from '@madison/core/madison/brain/asset-files';
import { AssetPreview } from './AssetPreview';
import { assetFolders, type AssetFileOf } from './brain-assets';
import type { BrainMap, MapNode } from './brain-graph';
import { formatBytes } from './brain-look';

const PREVIEW = 'h-32 w-full p-3';

function Placeholder({ icon: Icon, label }: { icon: typeof Image; label: string }) {
  return (
    <span className={cn(PREVIEW, 'flex flex-col items-center justify-center gap-1 bg-muted text-xs text-muted-foreground')}>
      <Icon className="size-6" aria-hidden />
      {label}
    </span>
  );
}

function AssetCard({
  node,
  fileOf,
  selected,
  onSelect,
}: {
  node: MapNode;
  fileOf: AssetFileOf;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const file = fileOf(node);
  const type = assetTypeLabel(node.id);
  return (
    <button
      type="button"
      // The open panel stays and shows this file instead.
      data-opens-detail=""
      title={node.id}
      onClick={() => onSelect(node.id)}
      className={cn(
        'flex w-full min-w-0 flex-col overflow-hidden rounded-md border bg-card text-left text-card-foreground hover:border-ring focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
        selected && 'border-ring shadow-sm',
      )}
    >
      {file?.image ? (
        <AssetPreview src={file.url} alt="" className={PREVIEW} fallback={<Placeholder icon={ImageOff} label="No preview" />} />
      ) : (
        <Placeholder icon={FileTextIcon} label={type} />
      )}
      <span className="w-full border-t px-2 py-1.5">
        <span className="block truncate text-sm font-medium">{node.title}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {type}, {formatBytes(node.bytes)}
        </span>
      </span>
    </button>
  );
}

/** Every file of the assets folder as a card, by folder: the images drawn, the rest by their type. */
export function AssetsView({
  map,
  fileOf,
  selected,
  onSelect,
}: {
  map: BrainMap;
  fileOf: AssetFileOf;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const [search, setSearch] = useState('');
  const folders = useMemo(() => assetFolders({ map, term: search }), [map, search]);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput value={search} onChange={setSearch} placeholder="Search assets" className="min-w-48 flex-1" />
      </div>
      {folders.length === 0 ? (
        <EmptyState
          icon={Image}
          title={search.trim() ? 'No asset matches' : 'No assets yet'}
          message={
            search.trim()
              ? 'Try another word from the title, the description or the path.'
              : 'Files in the assets folder of the knowledge base show here.'
          }
        />
      ) : null}
      {folders.map(({ folder, nodes }) => (
        <section key={folder} aria-label={folder} className="space-y-2">
          <h2 className="text-sm font-medium text-foreground">
            {folder} <span className="font-normal text-muted-foreground">{nodes.length}</span>
          </h2>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]">
            {nodes.map((node) => (
              <li key={node.id} className="min-w-0">
                <AssetCard node={node} fileOf={fileOf} selected={node.id === selected} onSelect={onSelect} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
