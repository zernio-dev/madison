import { CaretDown, Clock, LinkBreak, MagnifyingGlass, Question } from '@phosphor-icons/react/dist/ssr';
import { memo } from 'react';

import { Chip, progress, reveal } from '@/components/mocks/parts';

/** How long the Brain screen plays before the next tab, in seconds. */
export const BRAIN_SECONDS = 8;

type Node = { label: string; top: number; draft?: boolean };
type Column = { title: string; left: number; top: number; color: string; nodes: Node[] };

/** The columns of the brain map, at their Figma positions (Figma: Madison / Brain (minimal)). */
const COLUMNS: Column[] = [
  {
    title: 'Jobs',
    left: 0,
    top: 83.69,
    color: '#3b9eff',
    nodes: [
      { label: 'Daily brief', top: 112.8 },
      { label: 'Hourly review', top: 146.28 },
      { label: 'Weekly review', top: 179.76 },
      { label: 'Keyword audit', top: 213.24 },
    ],
  },
  {
    title: 'Skills',
    left: 154.29,
    top: 50.22,
    color: '#2f64a8',
    nodes: [
      { label: 'Account audit', top: 79.33 },
      { label: 'Budget pacing', top: 112.8 },
      { label: 'Ad copy', top: 146.28 },
      { label: 'Landing page audit', top: 179.76 },
      { label: 'Competitor research', top: 213.24 },
      { label: 'Search terms', top: 246.72 },
    ],
  },
  {
    title: 'Always loaded',
    left: 308.58,
    top: 100.43,
    color: '#2ec4a6',
    nodes: [
      { label: 'Master prompt', top: 129.54 },
      { label: 'Guidelines', top: 163.02 },
      { label: 'Data sources', top: 196.5 },
    ],
  },
  {
    title: 'Knowledge',
    left: 462.87,
    top: 33.48,
    color: '#f2b84b',
    nodes: [
      { label: 'Company', top: 62.59 },
      { label: 'Positioning', top: 96.07 },
      { label: 'Ideal customer', top: 129.54 },
      { label: 'Competitors', top: 163.02 },
      { label: 'Learnings log', top: 196.5 },
      { label: 'Ad formats', top: 229.98 },
      { label: 'pricing-2027.md', top: 263.45, draft: true },
    ],
  },
  {
    title: 'Products & assets',
    left: 617.15,
    top: 0,
    color: '#8a6a2e',
    nodes: [
      { label: 'City bike', top: 29.11 },
      { label: 'Cargo bike', top: 62.59 },
      { label: 'E-bike', top: 96.07 },
      { label: 'Repair service', top: 129.54 },
      { label: 'Logo', top: 196.5 },
      { label: 'Brand colours', top: 229.98 },
      { label: 'Typography', top: 263.45 },
      { label: 'Visual style', top: 296.93 },
    ],
  },
];

/** The assets of the last column have a grey bar; the draft a yellow one. */
const ASSET_LABELS = new Set(['Logo', 'Brand colours', 'Typography', 'Visual style']);
const DRAFT_COLOR = '#f5d63d';

const NODE_WIDTH = 110.62;
const NODE_MIDDLE = 10.19;

/** Which files read which, from left to right (Figma: Links). */
const LINKS: [string, string][] = [
  ['Daily brief', 'Budget pacing'],
  ['Daily brief', 'Ad copy'],
  ['Hourly review', 'Budget pacing'],
  ['Hourly review', 'Search terms'],
  ['Weekly review', 'Account audit'],
  ['Weekly review', 'Competitor research'],
  ['Weekly review', 'Landing page audit'],
  ['Keyword audit', 'Search terms'],
  ['Keyword audit', 'Competitor research'],
  ['Budget pacing', 'Master prompt'],
  ['Ad copy', 'Master prompt'],
  ['Landing page audit', 'Master prompt'],
  ['Competitor research', 'Master prompt'],
  ['Search terms', 'Master prompt'],
  ['Ad copy', 'Guidelines'],
  ['Landing page audit', 'Guidelines'],
  ['Account audit', 'Data sources'],
  ['Search terms', 'Data sources'],
  ['Master prompt', 'Positioning'],
  ['Master prompt', 'Ideal customer'],
  ['Guidelines', 'Positioning'],
  ['Guidelines', 'Ad formats'],
  ['Data sources', 'Learnings log'],
  ['Data sources', 'Competitors'],
  ['Company', 'City bike'],
  ['Company', 'E-bike'],
  ['Ideal customer', 'Repair service'],
  ['Learnings log', 'Cargo bike'],
  ['Positioning', 'Visual style'],
  ['Positioning', 'Brand colours'],
  ['Ad formats', 'Logo'],
  ['Ad formats', 'Typography'],
];

/** The path of one run: the daily brief, the skill it uses, and the files that skill reads. */
const PATH = ['Daily brief', 'Account audit', 'Master prompt', 'Company', 'Cargo bike'];

/** When the path starts to light up, and the time between two of its steps, in seconds. */
const PATH_AT = 2.6;
const PATH_STEP = 0.55;

const PLACES = new Map(
  COLUMNS.flatMap((column) => column.nodes.map((node) => [node.label, { left: column.left, top: node.top }] as const)),
);

/** The curve from the right side of one node to the left side of the next, as in the Figma links. */
function curve(from: string, to: string) {
  const a = PLACES.get(from);
  const b = PLACES.get(to);
  if (!a || !b) return '';
  const x1 = a.left + NODE_WIDTH;
  const y1 = a.top + NODE_MIDDLE;
  const x2 = b.left;
  const y2 = b.top + NODE_MIDDLE;
  const middle = (x1 + x2) / 2;
  return `M${x1} ${y1}C${middle} ${y1} ${middle} ${y2} ${x2} ${y2}`;
}

/**
 * Madison's Brain page: the company folder as a map, from the jobs to the skills they use and the files those read. The
 * columns come in, the links draw, and then the path of one run lights up, from the daily brief to the files it reads. A
 * new file waits as a draft at the end.
 */
export const BrainMock = memo(function BrainMock({ t }: { t: number }) {
  const links = progress(t, 1.3, 1.2);
  const reached = (label: string) => {
    const step = PATH.indexOf(label);
    return step >= 0 && t >= PATH_AT + step * PATH_STEP;
  };

  return (
    <div className="m-screen b-brain">
      <div className="b-map">
        <div className="b-toolbar">
          <span className="b-search">
            <MagnifyingGlass size={9.84} />
            <span className="m-c-placeholder">Search files</span>
          </span>
          <Chip className="m-select">
            Kind <CaretDown size={9.84} />
          </Chip>
          <Chip icon={<Clock size={9.84} />}>Stale&nbsp;&nbsp;10</Chip>
          <Chip icon={<Question size={9.84} />}>Open questions&nbsp;&nbsp;20</Chip>
          <Chip icon={<LinkBreak size={9.84} />}>Orphans&nbsp;&nbsp;2</Chip>
          <Chip icon={<LinkBreak size={9.84} />}>Broken links&nbsp;&nbsp;1</Chip>
        </div>
        <div className="b-canvas">
          <div className="b-graph">
            <svg className="b-links" width="727.78" height="317.31" viewBox="0 0 727.78 317.31" fill="none" aria-hidden="true">
              {LINKS.map(([from, to]) => (
                <path
                  key={`${from}-${to}`}
                  d={curve(from, to)}
                  pathLength={1}
                  stroke="#fafafa"
                  strokeOpacity={0.12}
                  strokeWidth={0.73}
                  strokeDasharray="1 1"
                  strokeDashoffset={1 - links}
                />
              ))}
              {PATH.slice(1).map((to, index) => {
                const from = PATH[index] ?? '';
                return (
                  <path
                    key={`${from}-${to}`}
                    d={curve(from, to)}
                    pathLength={1}
                    stroke="#fafafa"
                    strokeOpacity={0.75}
                    strokeWidth={0.73}
                    strokeDasharray="1 1"
                    strokeDashoffset={1 - progress(t, PATH_AT + index * PATH_STEP + 0.1, PATH_STEP)}
                  />
                );
              })}
              <path
                d={curve('Master prompt', 'pricing-2027.md')}
                pathLength={1}
                stroke={DRAFT_COLOR}
                strokeOpacity={0.6}
                strokeWidth={0.73}
                strokeDasharray="1 1"
                strokeDashoffset={1 - progress(t, 5.6, 0.6)}
              />
            </svg>

            {COLUMNS.map((column, index) => {
              const start = 0.15 + index * 0.22;
              return (
                <div key={column.title}>
                  <span className="b-column" style={{ left: column.left, top: column.top, ...reveal(t, start) }}>
                    <span className="m-dot" style={{ background: column.color, width: 4.37, height: 4.37 }} />
                    {column.title}
                  </span>
                  {column.nodes.map((node, row) => {
                    const lit = reached(node.label);
                    const bar = node.draft ? DRAFT_COLOR : ASSET_LABELS.has(node.label) ? '#9a9a9a' : column.color;
                    return (
                      <span
                        key={node.label}
                        className={`b-node${lit ? ' b-node--selected' : ''}${node.draft ? ' b-node--draft' : ''}`}
                        style={{ left: column.left, top: node.top, ...reveal(t, node.draft ? 5.9 : start + 0.08 + row * 0.04) }}
                      >
                        <span className="b-node__bar" style={{ background: bar }} />
                        <span className="b-node__label">{node.label}</span>
                      </span>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
});
