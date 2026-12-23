import type { CSSProperties } from 'react';
import type { LucideIcon } from '@/components/ui/icons';
import { BookOpen, FileText, Image, Link2Off, Package, Sparkles, Zap } from '@/components/ui/icons';
import { lighter, SERIES } from '@/libs/dashboards/chart-style';
import type { BrainEdge } from '@madison/core/madison/brain/contract';
import { KIND_ORDER, MISSING, type KnownKind } from './brain-graph';

const GREY = 'hsl(var(--muted-foreground))';
const WARNING = 'hsl(var(--warning))';

/**
 * Two families, so the map reads as "what Madison does" (blue: jobs, then the skills they run) and "what she knows" (green: knowledge,
 * then products), with the always-loaded core in ink and assets in grey. Amber and coral stay out: amber marks stale and broken here.
 */
const KIND_LOOK: Record<KnownKind | typeof MISSING, { label: string; icon: LucideIcon; colour: string }> = {
  job: { label: 'Jobs', icon: Zap, colour: SERIES.blue },
  skill: { label: 'Skills', icon: Sparkles, colour: lighter(SERIES.blue) },
  core: { label: 'Always loaded', icon: BookOpen, colour: SERIES.ink },
  knowledge: { label: 'Knowledge', icon: FileText, colour: SERIES.green },
  product: { label: 'Products', icon: Package, colour: lighter(SERIES.green) },
  asset: { label: 'Assets', icon: Image, colour: GREY },
  [MISSING]: { label: 'Missing files', icon: Link2Off, colour: WARNING },
};

export function kindLook(kind: string) {
  return KIND_LOOK[kind as KnownKind] ?? { label: kind.charAt(0).toUpperCase() + kind.slice(1), icon: FileText, colour: GREY };
}

export const KIND_OPTIONS = KIND_ORDER.map((kind) => ({ value: kind, label: KIND_LOOK[kind].label, icon: KIND_LOOK[kind].icon }));

const EDGE_LABEL: Record<string, string> = { imports: 'Imports', mentions: 'Mentions', reads: 'Reads', writes: 'May edit' };

export const edgeLabel = (edge: BrainEdge) => EDGE_LABEL[edge.kind] ?? edge.kind.charAt(0).toUpperCase() + edge.kind.slice(1);

/** Links are faint until something is picked: 600 of them at full strength would hide the nodes. */
export function edgeLook({ edge, strength }: { edge: BrainEdge; strength: 'faint' | 'full' | 'dimmed' }): {
  style: CSSProperties;
  arrow: boolean;
  colour: string;
} {
  const opacity = { faint: 0.35, full: 1, dimmed: 0.06 }[strength];
  if (edge.broken)
    return {
      style: { stroke: WARNING, strokeDasharray: '5 4', strokeWidth: 1.5, opacity: Math.max(opacity, 0.8) },
      arrow: true,
      colour: WARNING,
    };
  switch (edge.kind) {
    case 'writes':
      return { style: { stroke: SERIES.blue, strokeWidth: 1.5, opacity }, arrow: true, colour: SERIES.blue };
    case 'reads':
      return { style: { stroke: GREY, strokeWidth: 1, opacity }, arrow: true, colour: GREY };
    case 'imports':
      return { style: { stroke: SERIES.ink, strokeWidth: 1.5, opacity }, arrow: true, colour: SERIES.ink };
    default:
      return { style: { stroke: GREY, strokeWidth: 1, opacity: opacity * 0.6 }, arrow: false, colour: GREY };
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 999_500) return `${(bytes / 1000).toFixed(bytes < 10_000 ? 1 : 0)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}
