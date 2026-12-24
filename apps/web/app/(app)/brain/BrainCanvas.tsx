'use client';

import { memo, type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  Controls,
  type FitViewOptions,
  Handle,
  MarkerType,
  Panel,
  Position,
  ReactFlow,
  useReactFlow,
  useStore,
  type Edge,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from '@xyflow/react';
import { useTheme } from 'next-themes';
import '@xyflow/react/dist/style.css';
import { Clock, HelpCircle, Link2Off } from '@/components/ui/icons';
import { cn } from '@/libs/design-system';
import { StatusPill } from '@/components/ui/status-pill';
import { Tag } from '../tone';
import { AssetPreview } from './AssetPreview';
import { mapPreview, type AssetFileOf } from './brain-assets';
import { KIND_ORDER, layoutBrain, MISSING, nodeLayer, NODE_HEIGHT, NODE_WIDTH, type BrainMap, type MapNode } from './brain-graph';
import { edgeLook, kindLook } from './brain-look';

type BrainFlowNode = Node<{ node: MapNode; image: string | null; dimmed: boolean; selected: boolean }, 'brain'>;

const HIDDEN_HANDLE = 'pointer-events-none opacity-0';

function BrainNodeCard({ data }: NodeProps<BrainFlowNode>) {
  const { node, image, dimmed, selected } = data;
  const look = kindLook(node.kind);
  const Icon = look.icon;
  const { flags } = node;
  return (
    <div
      style={{ width: NODE_WIDTH, height: NODE_HEIGHT, borderLeftColor: look.colour }}
      className={cn(
        'flex cursor-pointer items-center gap-2 rounded-md border border-l-4 bg-card px-2 text-card-foreground hover:border-ring',
        node.kind === MISSING && 'border-dashed',
        node.own && 'bg-muted',
        selected && 'border-ring shadow-sm',
        dimmed && 'opacity-25',
      )}
    >
      {(['l-in', 'r-in'] as const).map((id) => (
        <Handle
          key={id}
          id={id}
          type="target"
          position={id === 'l-in' ? Position.Left : Position.Right}
          isConnectable={false}
          className={HIDDEN_HANDLE}
        />
      ))}
      {(['l-out', 'r-out'] as const).map((id) => (
        <Handle
          key={id}
          id={id}
          type="source"
          position={id === 'l-out' ? Position.Left : Position.Right}
          isConnectable={false}
          className={HIDDEN_HANDLE}
        />
      ))}
      {image ? <AssetPreview src={image} alt="" className="size-12 shrink-0 rounded-sm p-1" fallback={null} /> : null}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate text-sm font-medium">{node.title}</span>
        </div>
        <div className="flex min-w-0 items-center gap-1">
          <span className="truncate text-xs text-muted-foreground">{node.group}</span>
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {node.own ? <Tag tone="neutral">Madison</Tag> : null}
            {flags.stale ? <StatusPill size="sm" label="Stale" variant="warning" suffix={<Clock aria-hidden />} /> : null}
            {flags.brokenLinks > 0 ? (
              <StatusPill
                size="sm"
                title={`Broken links: ${flags.brokenLinks}`}
                label={String(flags.brokenLinks)}
                variant="warning"
                suffix={<Link2Off aria-label="Broken links" />}
              />
            ) : null}
            {flags.openQuestions > 0 ? (
              <Tag tone="neutral" className="gap-0.5">
                <HelpCircle className="size-3" aria-label="Open questions" />
                {flags.openQuestions}
              </Tag>
            ) : null}
            {flags.orphan ? <Tag tone="neutral">Orphan</Tag> : null}
          </span>
        </div>
      </div>
    </div>
  );
}

const NODE_TYPES = { brain: memo(BrainNodeCard) };
/** Under this width the legend takes the whole width beside the zoom buttons. */
const NARROW = 640;
/** The room around the files when the map fits its frame. On a narrow one the files end above the legend. */
const fitIn = (width: number): FitViewOptions<BrainFlowNode> => ({
  padding: width < NARROW ? { top: 0.05, x: 0.05, bottom: '120px' } : 0.05,
});

/** Links run left to right; one that points back, or stays in its column, leaves and enters on the side that keeps it short. */
function handlesFor({ from, to }: { from: number; to: number }): { sourceHandle: string; targetHandle: string } {
  if (from < to) return { sourceHandle: 'r-out', targetHandle: 'l-in' };
  if (from > to) return { sourceHandle: 'l-out', targetHandle: 'r-in' };
  return { sourceHandle: 'r-out', targetHandle: 'r-in' };
}

function useFlow({
  map,
  fileOf,
  emphasis,
  selected,
}: {
  map: BrainMap;
  fileOf: AssetFileOf;
  emphasis: Set<string> | null;
  selected: string | null;
}) {
  const positions = useMemo(() => layoutBrain(map), [map]);
  const flow = useMemo(() => {
    const layers = new Map(map.nodes.map((node) => [node.id, nodeLayer(node)]));
    const nodes: BrainFlowNode[] = map.nodes.map((node) => ({
      id: node.id,
      type: 'brain',
      position: positions.get(node.id) ?? { x: 0, y: 0 },
      data: {
        node,
        image: mapPreview({ node, fileOf }),
        dimmed: emphasis !== null && !emphasis.has(node.id),
        selected: node.id === selected,
      },
      draggable: false,
      connectable: false,
    }));
    const edges: Edge[] = map.edges.map((edge) => {
      const touches = selected !== null && (edge.from === selected || edge.to === selected);
      const shown = emphasis === null || (emphasis.has(edge.from) && emphasis.has(edge.to));
      const strength = touches ? 'full' : selected !== null || !shown ? 'dimmed' : 'faint';
      const look = edgeLook({ edge, strength });
      return {
        id: `${edge.from}->${edge.to}`,
        source: edge.from,
        target: edge.to,
        ...handlesFor({ from: layers.get(edge.from) ?? 0, to: layers.get(edge.to) ?? 0 }),
        style: look.style,
        markerEnd: look.arrow ? { type: MarkerType.ArrowClosed, color: look.colour, width: 14, height: 14 } : undefined,
        zIndex: touches ? 1 : 0,
        focusable: false,
        selectable: false,
      };
    });
    return { nodes, edges };
  }, [map, fileOf, positions, emphasis, selected]);
  return { ...flow, positions };
}

/** Brings a node picked from the side panel into view, at the zoom the person had. */
function useCentreOn({
  focus,
  positions,
}: {
  focus: { id: string; seq: number } | null;
  positions: Map<string, { x: number; y: number }>;
}) {
  const instance = useRef<ReactFlowInstance<BrainFlowNode, Edge> | null>(null);
  useEffect(() => {
    const position = focus ? positions.get(focus.id) : undefined;
    const flow = instance.current;
    if (!position || !flow) return;
    void flow.setCenter(position.x + NODE_WIDTH / 2, position.y + NODE_HEIGHT / 2, { zoom: Math.max(flow.getZoom(), 0.8) });
  }, [focus, positions]);
  return (flow: ReactFlowInstance<BrainFlowNode, Edge>) => {
    instance.current = flow;
  };
}

/** It wraps before it reaches the zoom buttons in the other corner, also on a phone. */
function Legend() {
  return (
    <Panel
      position="bottom-right"
      className="flex max-w-[calc(100%-5rem)] flex-wrap items-center gap-3 rounded-md border bg-card px-2 py-1 text-xs text-muted-foreground"
    >
      {[...KIND_ORDER, MISSING].map((kind) => {
        const look = kindLook(kind);
        return (
          <span key={kind} className="flex items-center gap-1">
            <span aria-hidden className="h-3 w-1 rounded-sm" style={{ background: look.colour }} />
            {look.label}
          </span>
        );
      })}
    </Panel>
  );
}

/**
 * The zoom buttons, and the map's own fit: when it opens, and when its frame gets another width (a phone that is turned), until the
 * person moves the map or opens a file of it (`held`).
 */
function MapControls({ moved, held }: { moved: RefObject<boolean>; held: boolean }) {
  const width = useStore((state) => state.width);
  const { fitView } = useReactFlow<BrainFlowNode>();
  useEffect(() => {
    if (width > 0 && !held && !moved.current) void fitView(fitIn(width));
  }, [width, held, moved, fitView]);
  const move = (by: boolean) => () => {
    moved.current = by;
  };
  return (
    <Controls showInteractive={false} fitViewOptions={fitIn(width)} onZoomIn={move(true)} onZoomOut={move(true)} onFitView={move(false)} />
  );
}

/** The knowledge base as a map: a click on a node picks it, a click on the empty canvas lets it go. */
export function BrainCanvas({
  map,
  fileOf,
  emphasis,
  selected,
  focus,
  onSelect,
}: {
  map: BrainMap;
  fileOf: AssetFileOf;
  emphasis: Set<string> | null;
  selected: string | null;
  /** A node to bring into view; a new `seq` centres again on the same node. */
  focus: { id: string; seq: number } | null;
  onSelect: (id: string | null) => void;
}) {
  const { nodes, edges, positions } = useFlow({ map, fileOf, emphasis, selected });
  const { resolvedTheme } = useTheme();
  const onInit = useCentreOn({ focus, positions });
  const moved = useRef(false);
  // The page keeps the last file that a link opened, and makes this map again for each visit to the tab: only a later one holds the map.
  const [openedBefore] = useState(focus);
  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={NODE_TYPES}
      onNodeClick={(_, node) => onSelect(node.id)}
      onPaneClick={() => onSelect(null)}
      onInit={onInit}
      // No event: Madison moved it, not the person.
      onMoveStart={(event) => {
        if (event) moved.current = true;
      }}
      nodesDraggable={false}
      nodesConnectable={false}
      elementsSelectable={false}
      deleteKeyCode={null}
      // The controls and the background follow the look of the page, light or dark, as the rule diagram does.
      colorMode={resolvedTheme === 'dark' ? 'dark' : 'light'}
      minZoom={0.1}
      proOptions={{ hideAttribution: true }}
      className="bg-muted"
    >
      <Background gap={16} size={1} />
      <MapControls moved={moved} held={focus !== openedBefore} />
      <Legend />
    </ReactFlow>
  );
}
