'use client';

import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/libs/utils/cn';
import type { McpServer } from './transcript';

type Health = 'connected' | 'connecting' | 'broken';

const PROBLEMS: Record<string, string> = {
  'needs-auth': 'not logged in',
  failed: 'failed',
  disabled: 'disabled',
};
const DOT: Record<Health, string> = {
  connected: 'bg-current opacity-50',
  connecting: 'animate-pulse border border-current motion-reduce:animate-none',
  broken: 'bg-current',
};
const ORDER: Record<Health, number> = { broken: 0, connecting: 1, connected: 2 };

function describe(server: McpServer): { name: string; health: Health; note: string | null } {
  if (server.status === 'connected') return { name: server.name, health: 'connected', note: null };
  const problem = PROBLEMS[server.status];
  return problem ? { name: server.name, health: 'broken', note: problem } : { name: server.name, health: 'connecting', note: 'connecting' };
}

function Dot({ health, className }: { health: Health; className?: string }) {
  return <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full transition-colors duration-700', DOT[health], className)} />;
}

export function McpStatus({ servers }: { servers: McpServer[] }) {
  if (servers.length === 0) return null;
  const rows = servers.map(describe).sort((a, b) => ORDER[a.health] - ORDER[b.health] || a.name.localeCompare(b.name));
  const connected = rows.filter((row) => row.health === 'connected').length;
  const overall: Health = rows.find((row) => row.health !== 'connected')?.health ?? 'connected';
  const count = `${connected}/${servers.length}`;
  const content = (
    <div className="space-y-1.5 text-left">
      <p className="font-medium">{count} MCPs connected</p>
      <ul className="space-y-0.5">
        {rows.map(({ name, health, note }) => (
          <li key={name} className="flex items-center gap-1.5">
            <Dot health={health} />
            <span className="truncate">{name}</span>
            {note ? <span className="opacity-70">{note}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
  return (
    <Tooltip content={content} delay={150} className="max-w-xs">
      <span
        tabIndex={0}
        aria-label={[`${count} MCPs connected`, ...rows.filter((row) => row.note).map(({ name, note }) => `${name}: ${note}`)].join('. ')}
        className="inline-flex cursor-default items-center gap-1.5 whitespace-nowrap rounded px-2 text-xs tabular-nums text-muted-foreground outline-none duration-500 animate-in fade-in focus-visible:text-foreground"
      >
        <Dot health={overall} className={overall === 'broken' ? 'text-foreground' : undefined} />
        {count} MCPs
      </span>
    </Tooltip>
  );
}
