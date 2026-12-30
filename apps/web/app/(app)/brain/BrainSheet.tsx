'use client';

import { type ReactNode, useState } from 'react';
import { Download, ImageOff, MessageCircle } from '@/components/ui/icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DetailView } from '@/components/ui/detail-view';
import type { DetailViewContent } from '@/components/ui/detail-view-types';
import { useShownWhileClosing } from '@/components/ui/drawer-swap';
import { assetTypeLabel, isAssetFile, isAssetPath } from '@madison/core/madison/brain/asset-files';
import type { BrainEdge } from '@madison/core/madison/brain/contract';
import { formatDay } from '@madison/core/madison/format';
import { StatusPill } from '@/components/ui/status-pill';
import { AssetPreview } from './AssetPreview';
import { BrainFile } from './BrainFile';
import { download, notServed, type AssetFile, type AssetFileOf } from './brain-assets';
import { linksOf, MISSING, type BrainMap, type MapNode } from './brain-graph';
import { edgeLabel, formatBytes, kindLook } from './brain-look';

/** In place of a "none", when the map left texts or links out. */
const NOT_KNOWN = 'Not known';

function Plain({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

/** A list shows this many of its links; the rest open with "Show n more". */
const LINKS_SHOWN = 10;

function LinkList({
  links,
  end,
  nodes,
  onJump,
  leftOut,
}: {
  links: BrainEdge[];
  end: 'from' | 'to';
  leftOut: boolean;
  nodes: Map<string, MapNode>;
  onJump: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (links.length === 0) return <Plain>{leftOut ? NOT_KNOWN : 'None.'}</Plain>;
  // The broken ones first: they need a person, and a long list does not hide them.
  const ordered = [...links.filter((edge) => edge.broken), ...links.filter((edge) => !edge.broken)];
  // A button that hides one link takes the place of that link.
  const folds = links.length > LINKS_SHOWN + 1;
  return (
    <div className="space-y-0.5">
      <ul className="space-y-0.5">
        {(folds && !open ? ordered.slice(0, LINKS_SHOWN) : ordered).map((edge) => {
          const id = edge[end];
          const other = nodes.get(id);
          const Icon = kindLook(other?.kind ?? MISSING).icon;
          return (
            <li key={`${edge.from}->${edge.to}`}>
              <Button variant="ghost" size="sm" className="h-8 w-full justify-start gap-2 px-1.5 text-sm" onClick={() => onJump(id)}>
                <Icon className="shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate">{other?.title ?? id}</span>
                <span className="ml-auto flex shrink-0 items-center gap-1 text-muted-foreground">
                  {edge.broken ? <StatusPill size="sm" label="Broken" variant="warning" /> : null}
                  {edgeLabel(edge)}
                </span>
              </Button>
            </li>
          );
        })}
      </ul>
      {folds ? (
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-1.5 text-xs text-muted-foreground hover:text-foreground"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Show less' : `Show ${links.length - LINKS_SHOWN} more`}
        </Button>
      ) : null}
    </div>
  );
}

function Learnings({ node, leftOut }: { node: MapNode; leftOut: boolean }) {
  if (node.learnings.length === 0) return <Plain>{leftOut ? NOT_KNOWN : 'Nothing recorded from staff in this file.'}</Plain>;
  return (
    <ul className="space-y-2">
      {node.learnings.map((learning) => (
        <li key={`${learning.date}:${learning.learning}`} className="space-y-0.5 text-sm">
          <p className="text-foreground">{learning.learning}</p>
          <p className="text-muted-foreground">
            {formatDay(learning.date)}, {learning.who}
            {learning.kind ? ` · ${learning.kind}` : ''}
          </p>
        </li>
      ))}
    </ul>
  );
}

function OpenQuestions({ node, leftOut }: { node: MapNode; leftOut: boolean }) {
  if (node.openQuestions.length === 0) return <Plain>{leftOut ? NOT_KNOWN : 'No open questions.'}</Plain>;
  return (
    <ol className="list-decimal space-y-1.5 pl-4 text-sm text-foreground">
      {node.openQuestions.map((question) => (
        <li key={question}>{question}</li>
      ))}
    </ol>
  );
}

function LargePreview({ node, src }: { node: MapNode; src: string }) {
  return (
    <div className="space-y-2">
      <AssetPreview
        src={src}
        alt={node.title}
        className="h-[min(50dvh,28rem)] w-full rounded-md border p-4"
        fallback={
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <ImageOff className="size-4 shrink-0" aria-hidden />
            The image did not load. Reload the page to try again.
          </p>
        }
      />
    </div>
  );
}

function lastCommitText(node: MapNode): ReactNode {
  if (!node.lastCommit) return undefined;
  return (
    <span className="min-w-0">
      {formatDay(node.lastCommit.date.slice(0, 10))}
      <span className="text-muted-foreground">, {node.lastCommit.subject}</span>
    </span>
  );
}

/** The files that the map reads as text: not a job, a missing file, an image or a PDF. */
const hasText = (node: MapNode) => node.kind !== MISSING && node.kind !== 'job' && node.id.endsWith('.md');

function describeNode({
  node,
  file,
  texts,
  map,
  nodes,
  onJump,
  onAsk,
}: {
  node: MapNode;
  file: AssetFile | null;
  texts: boolean;
  map: BrainMap;
  nodes: Map<string, MapNode>;
  onJump: (id: string) => void;
  /** Null for a person who only views. */
  onAsk: ((node: MapNode) => void) | null;
}): DetailViewContent {
  const look = kindLook(node.kind);
  const { incoming, outgoing } = linksOf({ edges: map.edges, id: node.id });
  const missing = node.kind === MISSING;
  const asset = isAssetPath(node.id) && !missing;
  const refusal = notServed(node);
  /** What the texts say of this file: of a text, that is known also when only links to assets are left out. */
  const saidLeftOut = isAssetFile(node.id) ? map.leftOut : map.textsLeftOut;
  // Madison's own files are always read.
  const leftOut = saidLeftOut && !node.own;
  const titled = (title: string, { length }: { length: number }, unsure: boolean) =>
    unsure && length === 0 ? title : `${title} (${length})`;
  // An image or a PDF holds no date, question or link that the map reads.
  const readable = !missing && (!asset || node.id.endsWith('.md'));
  return {
    media: { icon: look.icon },
    title: node.title,
    subtitle: node.description || undefined,
    status: missing ? { label: 'Missing', variant: 'danger' } : node.flags.stale ? { label: 'Stale', variant: 'warning' } : undefined,
    chips: (
      <>
        <Badge variant="outline">{look.label}</Badge>
        {node.own ? <Badge variant="outline">Madison</Badge> : null}
        {node.flags.orphan ? <Badge variant="outline">Nothing links here</Badge> : null}
      </>
    ),
    actions: [
      node.ref !== null &&
        onAsk && {
          label: asset ? 'Use in a chat' : 'Ask Madison',
          icon: MessageCircle,
          primary: true,
          onClick: () => onAsk(node),
        },
      file && {
        label: 'Download',
        icon: Download,
        onClick: () => download({ url: file.url, name: node.id.slice(node.id.lastIndexOf('/') + 1) }),
      },
    ],
    sections: [
      file?.image && { id: 'preview', content: <LargePreview node={node} src={file.url} /> },
      refusal && { id: 'refusal', content: <Plain>{refusal}</Plain> },
      {
        id: 'facts',
        fields: [
          { label: 'Group', value: node.group || undefined },
          { label: 'Path', value: node.id, copy: node.id },
          asset && { label: 'Type', value: assetTypeLabel(node.id) },
          readable && { label: 'Updated', value: node.updated ? formatDay(node.updated) : leftOut ? NOT_KNOWN : 'No date in the file' },
          { label: 'Last commit', value: lastCommitText(node) },
          !missing && { label: 'Size', value: formatBytes(node.bytes) },
        ],
      },
      readable && {
        id: 'questions',
        title: titled('Open questions', node.openQuestions, saidLeftOut),
        content: <OpenQuestions node={node} leftOut={leftOut} />,
      },
      (readable || node.learnings.length > 0) && {
        id: 'learnings',
        title: titled('Learnings', node.learnings, saidLeftOut),
        content: <Learnings node={node} leftOut={saidLeftOut} />,
      },
      {
        id: 'incoming',
        title: titled(asset ? 'Used by' : 'Linked from', incoming, saidLeftOut),
        content: <LinkList key={node.id} leftOut={saidLeftOut} links={incoming} end="from" nodes={nodes} onJump={onJump} />,
      },
      readable && {
        id: 'outgoing',
        title: titled('Links to', outgoing, map.leftOut),
        content: <LinkList key={node.id} leftOut={map.leftOut && !node.own} links={outgoing} end="to" nodes={nodes} onJump={onJump} />,
      },
    ],
    tabs:
      texts && hasText(node)
        ? [{ value: 'text', label: 'Text', sections: [{ id: 'text', content: <BrainFile path={node.id} from="text" /> }] }]
        : undefined,
  };
}

/** One file of the brain: its text, what it is, when it last changed, what staff still have to answer, and what it links to and from. */
export function BrainSheet({
  map,
  fileOf,
  selected,
  onSelect,
  onAsk,
  texts = true,
}: {
  map: BrainMap;
  fileOf: AssetFileOf;
  /** False for the demo, whose files have no text to read. */
  texts?: boolean;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** Null for a person who only views. */
  onAsk: ((node: MapNode) => void) | null;
}) {
  const nodes = new Map(map.nodes.map((node) => [node.id, node]));
  const node = selected ? (nodes.get(selected) ?? null) : null;
  // The panel keeps its width while it slides out.
  const shown = useShownWhileClosing({ open: node !== null, item: node });
  return (
    <DetailView
      open={node !== null}
      onClose={() => onSelect(null)}
      item={node}
      size={shown && (fileOf(shown)?.image || (texts && hasText(shown))) ? 'lg' : 'md'}
      describe={(item) => describeNode({ node: item, file: fileOf(item), texts, map, nodes, onJump: onSelect, onAsk })}
    />
  );
}
