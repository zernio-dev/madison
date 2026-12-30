import dagre from 'dagre';
import { isAssetFile } from '@madison/core/madison/brain/asset-files';
import type { Brain, BrainEdge, BrainNode } from '@madison/core/madison/brain/contract';

const STALE_AFTER_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The share of the always-loaded cap past which the meter turns amber. */
const NEAR_CAP = 0.9;

/** Left to right: what runs, what it uses, what every session loads, then what it knows. */
export const KIND_ORDER = ['job', 'skill', 'core', 'knowledge', 'product'] as const;
export type KnownKind = (typeof KIND_ORDER)[number];
/** A link's target that does not exist: drawn as its own node so the broken link has somewhere to point. */
export const MISSING = 'missing';
const FALLBACK_LAYER = KIND_ORDER.indexOf('knowledge');

export type Highlight = 'stale' | 'questions' | 'orphans' | 'broken';

interface NodeFlags {
  stale: boolean;
  orphan: boolean;
  openQuestions: number;
  brokenLinks: number;
}

export interface MapNode extends BrainNode {
  flags: NodeFlags;
}

export interface BrainMap {
  nodes: MapNode[];
  edges: BrainEdge[];
  /** Some texts or links are not on the map: where it has none, there can be one. */
  leftOut: boolean;
  /** Of `leftOut`: also some of the texts and the links between them, and not only of the assets. */
  textsLeftOut: boolean;
}

const NO_FLAGS: NodeFlags = { stale: false, orphan: false, openQuestions: 0, brokenLinks: 0 };

function layerOf(kind: string): number {
  const layer = KIND_ORDER.indexOf(kind as KnownKind);
  return layer === -1 ? FALLBACK_LAYER : layer;
}

/** `updated` when the file has one, else the date of its last commit. */
function lastTouched(node: BrainNode): string | null {
  return node.updated ?? node.lastCommit?.date.slice(0, 10) ?? null;
}

export function isStale({ node, now }: { node: BrainNode; now: Date }): boolean {
  const touched = lastTouched(node);
  if (!touched) return false;
  const today = Date.parse(now.toISOString().slice(0, 10));
  return (today - Date.parse(touched)) / DAY_MS > STALE_AFTER_DAYS;
}

const canBeOrphan = (kind: string) => kind !== 'core' && kind !== 'job' && kind !== MISSING;

function missingNode({ path, kind }: { path: string; kind: string }): MapNode {
  return {
    id: path,
    kind,
    title: path.split('/').pop() ?? path,
    description: 'Linked to, but the file does not exist.',
    group: 'Missing',
    ref: null,
    bytes: 0,
    updated: null,
    lastCommit: null,
    openQuestions: [],
    learnings: [],
    flags: NO_FLAGS,
  };
}

/** Something is not in the answer: a text, or a link to an asset. */
const isLeftOut = (brain: Brain) => Boolean(brain.partial || brain.textsUnread);

/** The whole brain, the assets too, with every node's flags, plus a node for each missing link target. */
export function buildBrainMap({ brain, now }: { brain: Brain; now: Date }): BrainMap {
  const known = new Set(brain.nodes.map((node) => node.id));
  const incoming = new Map<string, number>();
  const broken = new Map<string, number>();
  for (const edge of brain.edges) {
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
    if (edge.broken) broken.set(edge.from, (broken.get(edge.from) ?? 0) + 1);
  }
  const leftOut = isLeftOut(brain);
  const textsLeftOut = Boolean((brain.textsLeftOut ?? brain.partial) || brain.textsUnread);
  const nodes: MapNode[] = brain.nodes.map((node) => ({
    ...node,
    // A Markdown file of the assets folder is a text that Madison knows.
    kind: node.kind === 'asset' && !isAssetFile(node.id) ? 'knowledge' : node.kind,
    flags: {
      // Madison's own files are not the company's to bring up to date or to link.
      stale: !node.own && isStale({ node, now }),
      // With links left out, no link is known to be missing.
      orphan: !node.own && !(isAssetFile(node.id) ? leftOut : textsLeftOut) && canBeOrphan(node.kind) && !incoming.has(node.id),
      openQuestions: node.openQuestions.length,
      brokenLinks: broken.get(node.id) ?? 0,
    },
  }));
  const missing = [...new Set(brain.edges.filter((edge) => !known.has(edge.to)).map((edge) => edge.to))];
  return { nodes: [...nodes, ...missing.map((path) => missingNode({ path, kind: MISSING }))], edges: brain.edges, leftOut, textsLeftOut };
}

/** What the map draws: the texts and the links between them. A company can have thousands of images, and the panel of a file lists its own. */
export function textMapOf(map: BrainMap): BrainMap {
  return {
    ...map,
    leftOut: map.textsLeftOut,
    nodes: map.nodes.filter((node) => !isAssetFile(node.id)),
    edges: map.edges.filter((edge) => !isAssetFile(edge.from) && !isAssetFile(edge.to)),
  };
}

/** The layer a missing target would sit in, guessed from its path, so its dashed link reads in the right direction. */
function missingLayer(path: string): number {
  if (path.startsWith('knowledge/products/')) return layerOf('product');
  if (path.startsWith('.claude/skills/')) return layerOf('skill');
  return layerOf('knowledge');
}

export const nodeLayer = (node: Pick<BrainNode, 'id' | 'kind'>) => (node.kind === MISSING ? missingLayer(node.id) : layerOf(node.kind));

export interface BrainStats {
  /** As of the map: a count of zero can be more. */
  leftOut: boolean;
  /** The same for the broken links: one to an asset can be left out when the texts are all there. */
  brokenLeftOut: boolean;
  files: number;
  links: number;
  alwaysLoaded: { bytes: number; cap?: number; nearCap: boolean };
  broken: number;
  openQuestions: number;
  orphans: number;
  stale: number;
}

/** The figures of the text map. A broken link counts also when it leads to an asset: its file is marked. */
export function brainStats({ brain, map }: { brain: Brain; map: BrainMap }): BrainStats {
  const real = map.nodes.filter((node) => node.kind !== MISSING);
  const { bytes, cap } = brain.alwaysLoaded;
  return {
    leftOut: map.leftOut,
    brokenLeftOut: isLeftOut(brain),
    files: real.filter((node) => node.kind !== 'job').length,
    links: map.edges.length,
    alwaysLoaded: { bytes, cap, nearCap: cap !== undefined && cap > 0 && bytes / cap > NEAR_CAP },
    broken: brain.edges.filter((edge) => edge.broken).length,
    openQuestions: real.reduce((sum, node) => sum + node.flags.openQuestions, 0),
    orphans: real.filter((node) => node.flags.orphan).length,
    stale: real.filter((node) => node.flags.stale).length,
  };
}

function hasHighlight({ node, highlight }: { node: MapNode; highlight: Highlight }): boolean {
  switch (highlight) {
    case 'stale':
      return node.flags.stale;
    case 'questions':
      return node.flags.openQuestions > 0;
    case 'orphans':
      return node.flags.orphan;
    case 'broken':
      return node.flags.brokenLinks > 0 || node.kind === MISSING;
  }
}

export function matchesSearch({ node, term }: { node: BrainNode; term: string }): boolean {
  const needle = term.trim().toLowerCase();
  if (!needle) return true;
  return [node.title, node.description, node.group, node.id].some((text) => text.toLowerCase().includes(needle));
}

/** A kind filter drops nodes and their links; a missing target stays while a node that links to it does. */
export function filterByKind({ map, kinds }: { map: BrainMap; kinds: readonly string[] }): BrainMap {
  if (kinds.length === 0) return map;
  const wanted = new Set(kinds);
  const kept = new Set(map.nodes.filter((node) => node.kind !== MISSING && wanted.has(node.kind)).map((node) => node.id));
  const edges = map.edges.filter((edge) => kept.has(edge.from) && (kept.has(edge.to) || edge.broken));
  for (const edge of edges) kept.add(edge.to);
  return { ...map, nodes: map.nodes.filter((node) => kept.has(node.id)), edges };
}

export function linksOf({ edges, id }: { edges: BrainEdge[]; id: string }): { incoming: BrainEdge[]; outgoing: BrainEdge[] } {
  return { incoming: edges.filter((edge) => edge.to === id), outgoing: edges.filter((edge) => edge.from === id) };
}

/**
 * Which nodes stay at full strength; null when nothing narrows the view. A selected node shows itself and its neighbours; with
 * no selection, the search and every highlight that is on must all match.
 */
export function emphasised({
  map,
  selected,
  term,
  highlights,
}: {
  map: BrainMap;
  selected: string | null;
  term: string;
  highlights: readonly Highlight[];
}): Set<string> | null {
  if (selected) {
    const shown = new Set([selected]);
    for (const edge of map.edges) {
      if (edge.from === selected) shown.add(edge.to);
      if (edge.to === selected) shown.add(edge.from);
    }
    return shown;
  }
  if (!term.trim() && highlights.length === 0) return null;
  return new Set(
    map.nodes
      .filter((node) => matchesSearch({ node, term }) && highlights.every((highlight) => hasHighlight({ node, highlight })))
      .map((node) => node.id),
  );
}

export const NODE_WIDTH = 232;
export const NODE_HEIGHT = 64;
const COLUMN_GAP = 120;
const ROW_GAP = 12;
const LAYER_ANCHOR = '\u0000layer:';
const ANCHOR_WEIGHT = 100;
/** Dagre takes seconds past this many files and links, and the page waits for it: a larger map has its columns by group and title. */
const MOST_ORDERED = 2000;

const byGroupThenTitle = (a: BrainNode, b: BrainNode) => a.group.localeCompare(b.group) || a.title.localeCompare(b.title);

/** Dagre's crossing reduction orders each column; links inside one column are left out, since they say nothing about order. */
function dagreOrder(map: BrainMap): Map<string, number> {
  const graph = new dagre.graphlib.Graph();
  graph.setGraph({ rankdir: 'LR', nodesep: ROW_GAP, ranksep: COLUMN_GAP });
  graph.setDefaultEdgeLabel(() => ({}));
  KIND_ORDER.forEach((_, layer) => {
    graph.setNode(`${LAYER_ANCHOR}${layer}`, { width: 1, height: 1 });
    if (layer > 0) graph.setEdge(`${LAYER_ANCHOR}${layer - 1}`, `${LAYER_ANCHOR}${layer}`, { minlen: 1, weight: ANCHOR_WEIGHT });
  });
  const layers = new Map(map.nodes.map((node) => [node.id, nodeLayer(node)]));
  for (const node of [...map.nodes].sort(byGroupThenTitle)) {
    graph.setNode(node.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
    graph.setEdge(`${LAYER_ANCHOR}${layers.get(node.id)}`, node.id, { minlen: 1, weight: 1 });
  }
  for (const edge of map.edges) {
    const from = layers.get(edge.from);
    const to = layers.get(edge.to);
    if (from === undefined || to === undefined || from === to) continue;
    const [low, high] = from < to ? [edge.from, edge.to] : [edge.to, edge.from];
    graph.setEdge(low, high, { minlen: Math.abs(to - from), weight: 1 });
  }
  dagre.layout(graph);
  return new Map(map.nodes.map((node) => [node.id, graph.node(node.id).y]));
}

/** Top-left positions: one column per kind, each column ordered by dagre and packed around the middle so nothing overlaps. */
export function layoutBrain(map: BrainMap): Map<string, { x: number; y: number }> {
  const order =
    map.nodes.length + map.edges.length > MOST_ORDERED
      ? new Map([...map.nodes].sort(byGroupThenTitle).map((node, at) => [node.id, at]))
      : dagreOrder(map);
  const columns = new Map<number, MapNode[]>();
  for (const node of map.nodes) {
    const layer = nodeLayer(node);
    columns.set(layer, [...(columns.get(layer) ?? []), node]);
  }
  const usedLayers = [...columns.keys()].sort((a, b) => a - b);
  const positions = new Map<string, { x: number; y: number }>();
  usedLayers.forEach((layer, column) => {
    const nodes = (columns.get(layer) ?? []).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    const height = nodes.length * (NODE_HEIGHT + ROW_GAP) - ROW_GAP;
    nodes.forEach((node, row) =>
      positions.set(node.id, { x: column * (NODE_WIDTH + COLUMN_GAP), y: row * (NODE_HEIGHT + ROW_GAP) - height / 2 }),
    );
  });
  return positions;
}
