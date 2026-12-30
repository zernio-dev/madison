'use client';

import { Fragment, type ReactNode, useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { MCP_PROBLEM_TEXT } from '@madison/core/madison/setup/mcp-servers-contract';

import { PromptInputButton } from '@/components/ai-elements/prompt-input';
import { ZernioMark } from '@/components/shell/ZernioLogo';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ChevronDown, Plug, Plus } from '@/components/ui/icons';
import { ErrorMark } from '@/components/ui/marks';
import { toast } from '@/components/ui/sonner';
import { SwitchMark } from '@/components/ui/switch';

import {
  MCP_SERVERS_MAX,
  type McpServerView,
  setAgentHeard,
  tellAgentAgain,
  useAgentHeard,
  useMcpServers,
} from '../settings/mcp-servers-api';
import { McpServerDrawer } from '../settings/McpServerDrawer';
import { useMcpSwitch } from '../settings/use-mcp-switch';
import { serverLabel } from './tool-names';
import type { McpServer } from './transcript';

const NO_ANSWER: ReadonlySet<string> = new Set([MCP_PROBLEM_TEXT.timeout, MCP_PROBLEM_TEXT.unreachable]);

/** The problem in a few words. The side panel of the server has the whole text, and what to do. */
function shortProblem({ problem, hasKey }: McpServerView): string | null {
  if (problem === null) return null;
  if (problem === MCP_PROBLEM_TEXT.refused_key) return hasKey ? 'Needs a new key' : 'Needs a key';
  if (problem === MCP_PROBLEM_TEXT.server_error) return 'Answers with an error';
  return NO_ANSWER.has(problem) ? 'Does not answer' : 'Does not work';
}

/** The states of a server in the open chat that are a problem. `connected`, and a state on the way to it, are not. */
const CHAT_PROBLEMS: Record<string, string> = { 'needs-auth': 'Not signed in', failed: 'Does not answer', disabled: 'Does not work' };
const ZERNIO_PROBLEMS: Record<string, string> = { ...CHAT_PROBLEMS, 'needs-auth': 'Connect it again' };

const PROBLEM_ITEM = 'pl-8 look-v2:pl-8';

function ServerItems({ server, onShow }: { server: McpServerView; onShow: (id: string) => void }) {
  const { on, saving, turn } = useMcpSwitch(server);
  const problem = shortProblem(server);
  return (
    <>
      <DropdownMenuItem
        role="menuitemcheckbox"
        aria-checked={on}
        onSelect={(event) => {
          // The menu stays: the person sees the switch move, and can change another one.
          event.preventDefault();
          if (!saving) turn(!on);
        }}
      >
        <Plug aria-hidden className="text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">{server.name}</span>
        <SwitchMark on={on} />
      </DropdownMenuItem>
      {problem ? (
        <DropdownMenuItem aria-label={`${server.name}: ${problem}`} className={PROBLEM_ITEM} onSelect={() => onShow(server.id)}>
          <span>
            <ErrorMark />
            {problem}
          </span>
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

/** A server of the installation itself, which nobody turns off here. */
function FixedItem({ name, icon }: { name: string; icon: ReactNode }) {
  return (
    <DropdownMenuItem
      role="menuitemcheckbox"
      aria-label={`${name}, always on`}
      aria-checked
      aria-disabled
      onSelect={(event) => event.preventDefault()}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="text-muted-foreground">Always on</span>
    </DropdownMenuItem>
  );
}

/** The MCP servers that Madison can use, in the row of the message box, and the menu to turn them on and off and to add one. */
export function McpButton({
  session,
  onShow,
}: {
  /** The servers of the open chat, as its process has them. */
  session: McpServer[];
  /** Opens the side panel of a server, or of a new one. */
  onShow: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const picked = useRef<string | null>(null);
  const pick = (id: string) => {
    picked.current = id;
  };
  const { data: servers, isPending, refetch } = useMcpServers();
  const heard = useAgentHeard();
  const tell = useMutation({
    mutationFn: tellAgentAgain,
    onSuccess: (change) => setAgentHeard(queryClient, change),
    onError: (error) => toast.error(error instanceof Error ? error.message : 'That did not work. Try again.'),
  });
  const zernio = ZERNIO_PROBLEMS[session.find(({ name }) => name === 'zernio')?.status ?? ''] ?? null;
  // The other servers of `mcp-servers.json`. The own servers of the workspace are in `servers`.
  const fixed = session
    .filter(({ name }) => name !== 'zernio' && !name.startsWith('custom-'))
    .map(({ name, status }) => ({ name: serverLabel(name), problem: CHAT_PROBLEMS[status] ?? null }));
  const used = servers?.filter(({ enabled }) => enabled) ?? [];
  const problems = [
    ...(zernio ? [`Zernio: ${zernio}`] : []),
    ...fixed.flatMap(({ name, problem }) => (problem ? [`${name}: ${problem}`] : [])),
    ...used.flatMap((server) => {
      const problem = shortProblem(server);
      return problem ? [`${server.name}: ${problem}`] : [];
    }),
    ...(heard ? [] : ['The last change does not work yet']),
  ];
  const count = servers ? 1 + fixed.length + used.length : null;
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <PromptInputButton size="sm" aria-label={[count === null ? 'MCP servers' : `MCP servers: ${count} on`, ...problems].join('. ')}>
          <Plug aria-hidden className="size-4" />
          <span className="tabular-nums">
            {count}
            <span className="@max-[40rem]:hidden"> {count === 1 ? 'MCP' : 'MCPs'}</span>
          </span>
          {problems.length > 0 ? <ErrorMark className="mr-0" /> : null}
          <ChevronDown aria-hidden className="size-3 opacity-60" />
        </PromptInputButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="top"
        collisionPadding={8}
        // Not in `onSelect`: the side panel gives the focus back to what had it, and that must be the button and not a row that is gone.
        onCloseAutoFocus={() => {
          if (picked.current) onShow(picked.current);
          picked.current = null;
        }}
        className="max-h-(--radix-dropdown-menu-content-available-height) w-64 overflow-y-auto"
      >
        {heard ? null : (
          <>
            <DropdownMenuItem
              onSelect={(event) => {
                event.preventDefault();
                if (!tell.isPending) tell.mutate();
              }}
            >
              <span>
                <ErrorMark />
                {tell.isPending ? 'Trying…' : 'The last change does not work yet. Try again'}
              </span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <FixedItem name="Zernio" icon={<ZernioMark />} />
        {zernio ? (
          <DropdownMenuItem asChild className={PROBLEM_ITEM}>
            <Link href="/settings" aria-label={`Zernio: ${zernio}`}>
              <span>
                <ErrorMark />
                {zernio}
              </span>
            </Link>
          </DropdownMenuItem>
        ) : null}
        {fixed.map(({ name, problem }) => (
          <Fragment key={name}>
            <FixedItem name={name} icon={<Plug aria-hidden className="text-muted-foreground" />} />
            {problem ? (
              <DropdownMenuItem
                aria-label={`${name}: ${problem}`}
                aria-disabled
                className={PROBLEM_ITEM}
                onSelect={(event) => event.preventDefault()}
              >
                <span>
                  <ErrorMark />
                  {problem}
                </span>
              </DropdownMenuItem>
            ) : null}
          </Fragment>
        ))}
        {servers?.map((server) => (
          <ServerItems key={server.id} server={server} onShow={pick} />
        ))}
        {servers ? null : isPending ? (
          <DropdownMenuItem disabled>Loading…</DropdownMenuItem>
        ) : (
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault();
              void refetch();
            }}
          >
            The MCP servers did not load. Try again
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!servers || servers.length >= MCP_SERVERS_MAX} onSelect={() => pick('new')}>
          <Plus aria-hidden />
          Add MCP server
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The side panel of Settings, over the chat. It stands outside the message box: its form in the form there would send the message too. */
export function McpDrawer({ shown, onShow }: { shown: string | null; onShow: (id: string | null) => void }) {
  const { data: servers } = useMcpServers();
  return <McpServerDrawer shown={shown === 'new' ? 'new' : (servers?.find(({ id }) => id === shown) ?? null)} onShow={onShow} />;
}
