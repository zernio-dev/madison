'use client';

import '@xyflow/react/dist/style.css';
import { createContext, memo, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Handle, Position, ReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import { useTheme } from 'next-themes';
import type { MadisonPlatform } from '@madison/core/madison/config';
import type { RuleDiagram as RuleDiagramData } from '@madison/core/madison/user-rules/rule-diagram';
import { MADISON_PLATFORM_ICONS } from '@/app/(app)/platform';
import { Bell, Filter, Megaphone, SlidersHorizontal, UserCheck, Zap, type LucideIcon } from '@/components/ui/icons';
import { WarningMark } from '@/components/ui/marks';
import { PlatformTile } from '@/libs/platform-icons';
import { cn } from '@/libs/utils/cn';
import { RuleConditions } from './RuleConditions';
import { depthOf, diagramSteps, NO_CONDITION, stepSpeech, type DiagramStep, type StepId } from './rule-diagram-model';

/**
 * A rule drawn as a column of boxes, in the look of Zernio's rule builder: Trigger, Applies to, If, then an approval, a change and a
 * notification, each only if the rule has it. It only shows: nothing moves, zooms, selects or connects.
 */

/** The width of the boxes. A rule with groups of conditions gets more for each group inside another. On a phone they take the width of the page. */
const CARD_WIDTH = 260;
const GROUP_WIDTHS = [CARD_WIDTH, 360, 420, 480];
/** The space between two boxes. */
const ROW_GAP = 40;
/** Until the browser has measured a box, it takes the height of one with two lines. */
const UNMEASURED_HEIGHT = 72;
const FRAME = 8;

type StepNode = Node<{ step: DiagramStep; first: boolean; last: boolean; width: number }, 'step'>;

const ICONS: Record<StepId, LucideIcon> = {
  trigger: Zap,
  about: Megaphone,
  if: Filter,
  approval: UserCheck,
  change: SlidersHorizontal,
  alert: Bell,
  nothing: SlidersHorizontal,
};

/** React Flow's own colours are for a light page; these tokens read in both looks. Inline, so that they win over its style sheet. */
const THEME = { '--xy-edge-stroke-default': 'hsl(var(--muted-foreground) / 0.6)', background: 'transparent' } as CSSProperties;
const HANDLE = 'size-2! border-0! bg-foreground/40!';

/**
 * Takes the height of a box from the page. Never from React Flow's store: the diagram gives it the heights that it knows, so a read of
 * the store can bring back an old height, and then the old and the new one replace each other without end.
 */
const OnHeight = createContext<(id: string, height: number) => void>(() => undefined);

function StepCard({ id, data: { step, first, last, width } }: NodeProps<StepNode>) {
  const Icon = ICONS[step.id];
  const ref = useRef<HTMLDivElement>(null);
  const onHeight = useContext(OnHeight);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const watch = new ResizeObserver(() => onHeight(id, element.offsetHeight));
    watch.observe(element);
    return () => watch.disconnect();
  }, [id, onHeight]);
  return (
    <div ref={ref} style={{ width }} className="rounded-md border border-muted-foreground/25 bg-card px-3 py-2 text-foreground shadow-xs">
      {first ? null : <Handle type="target" position={Position.Top} isConnectable={false} className={HANDLE} />}
      <div className="flex items-start gap-2">
        <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', step.id === 'trigger' ? 'text-primary' : 'text-muted-foreground')} />
        <span className="type-label min-w-0 flex-1">{step.label}</span>
        {step.platform ? <PlatformTile platform={MADISON_PLATFORM_ICONS[step.platform]} size="sm" /> : null}
      </div>
      {step.conditions ? (
        <div className="mt-1.5 flex flex-col gap-1.5">
          {step.conditions.map(({ heading, group }) => (
            <div key={heading} className="flex flex-col gap-1">
              {heading ? <p className="type-caption">{heading}</p> : null}
              {group ? (
                <RuleConditions group={group} currency={step.currency} className="type-caption" />
              ) : (
                <p className="type-caption">{NO_CONDITION}</p>
              )}
            </div>
          ))}
        </div>
      ) : (
        <ul className="mt-1 flex flex-col gap-0.5">
          {step.lines.map(({ text, tone }, index) => (
            <li key={index} className={cn('type-caption wrap-break-word', tone === 'warning' && 'font-medium text-foreground')}>
              {tone === 'warning' ? <WarningMark /> : null}
              {text}
            </li>
          ))}
        </ul>
      )}
      {last ? null : <Handle type="source" position={Position.Bottom} isConnectable={false} className={HANDLE} />}
    </div>
  );
}

const NODE_TYPES = { step: memo(StepCard) };

/** Where each box starts: below the one before it, at the height the browser measured, else an estimate. */
export function placeSteps({ steps, heights }: { steps: readonly DiagramStep[]; heights: ReadonlyMap<string, number> }): {
  tops: number[];
  height: number;
} {
  let next = 0;
  const tops = steps.map(({ id }) => {
    const top = next;
    next += (heights.get(id) ?? UNMEASURED_HEIGHT) + ROW_GAP;
    return top;
  });
  return { tops, height: Math.max(0, next - ROW_GAP) };
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(element.clientWidth);
    const watch = new ResizeObserver(() => setWidth(element.clientWidth));
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  return { ref, width };
}

export function RuleDiagram({
  diagram,
  platform,
  timeZone,
  name,
  className,
}: {
  diagram: RuleDiagramData;
  platform: MadisonPlatform;
  /** The time zone that dates of the rule are written in. */
  timeZone: string;
  /** Names the diagram for a screen reader, on a page of many. */
  name: string;
  className?: string;
}) {
  const steps = useMemo(() => diagramSteps({ diagram, platform, timeZone }), [diagram, platform, timeZone]);
  const { ref, width } = useWidth();
  const [heights, setHeights] = useState<Map<string, number>>(new Map());
  const keep = useCallback((id: string, height: number) => {
    if (height > 0) setHeights((before) => (before.get(id) === height ? before : new Map(before).set(id, height)));
  }, []);
  const { resolvedTheme } = useTheme();
  // A unique id per diagram: React Flow's ids would otherwise repeat on a page of many.
  const flowId = useId().replace(/:/g, '');
  const place = useMemo(() => placeSteps({ steps, heights }), [steps, heights]);
  // A card wider than its frame is cut off. So a wide card gives way first, and a frame that is too narrow for the smallest card shrinks the chain.
  const wanted = GROUP_WIDTHS[Math.min(depthOf(steps), GROUP_WIDTHS.length - 1)];
  const cardWidth = width > 0 ? Math.max(CARD_WIDTH, Math.min(wanted, width - 2 * FRAME)) : wanted;
  const zoom = width > 0 ? Math.min(1, (width - 2 * FRAME) / cardWidth) : 1;

  // The same objects until the layout changes: a node that is a new object is measured again, and hidden until it is.
  const { nodes, edges } = useMemo(() => {
    const nodes: StepNode[] = steps.map((step, index) => ({
      id: step.id,
      type: 'step',
      position: { x: 0, y: place.tops[index] },
      data: { step, first: index === 0, last: index === steps.length - 1, width: cardWidth },
      ...(heights.has(step.id) ? { measured: { width: cardWidth, height: heights.get(step.id) } } : {}),
      ariaLabel: stepSpeech(step),
      domAttributes: { 'aria-roledescription': 'step' },
      draggable: false,
      selectable: false,
      connectable: false,
      focusable: true,
    }));
    const edges: Edge[] = steps.slice(1).map((step, index) => ({
      id: `${steps[index].id}-${step.id}`,
      source: steps[index].id,
      target: step.id,
      type: 'smoothstep',
      // The line between two boxes says nothing a screen reader needs: the boxes are in order.
      domAttributes: { 'aria-hidden': true },
      focusable: false,
      selectable: false,
    }));
    return { nodes, edges };
  }, [steps, place, heights, cardWidth]);
  const viewport = useMemo(() => ({ x: Math.max(FRAME, (width - cardWidth * zoom) / 2), y: FRAME, zoom }), [width, cardWidth, zoom]);

  return (
    <div ref={ref} style={{ height: Math.ceil(place.height * zoom + 2 * FRAME) }} className={cn('w-full', className)}>
      <OnHeight value={keep}>
        <ReactFlow
          id={flowId}
          role="group"
          aria-label={`${name}: diagram`}
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          viewport={viewport}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          edgesFocusable={false}
          panOnDrag={false}
          panOnScroll={false}
          zoomOnScroll={false}
          zoomOnPinch={false}
          zoomOnDoubleClick={false}
          panActivationKeyCode={null}
          zoomActivationKeyCode={null}
          preventScrolling={false}
          deleteKeyCode={null}
          disableKeyboardA11y
          colorMode={resolvedTheme === 'dark' ? 'dark' : 'light'}
          proOptions={{ hideAttribution: true }}
          style={THEME}
          className={cn(
            // React Flow's pane stops touch scrolling. This diagram never pans, so a swipe over it should scroll the page. Important: its style sheet is not in a layer.
            '[&_.react-flow__pane]:touch-pan-y!',
            '[&_.react-flow__node:focus-visible]:outline-none [&_.react-flow__node:focus-visible>div]:border-foreground [&_.react-flow__node:focus-visible>div]:ring-2 [&_.react-flow__node:focus-visible>div]:ring-foreground/15',
          )}
        />
      </OnHeight>
    </div>
  );
}
