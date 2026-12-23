'use client';

import { useState, type DragEvent, type ReactNode } from 'react';
import {
  AlertCircle,
  CalendarDays,
  ChevronRight,
  CircleStop,
  Clock,
  Folder,
  FolderOpen,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  Repeat,
  Trash2,
  X,
} from '@/components/ui/icons';
import { CalendarClock, Mail } from '@/components/ui/icons';
import { FolderInput, FolderOutput, FolderPlus, MailOpen, MessageCircleQuestion } from '@/components/shell/madison-icons';
import ConfirmDialog from '@/components/ui/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ResizeHandle, type ResizableWidth } from '@/components/ui/resize-handle';
import { SectionHeader } from '@/components/ui/section-header';
import { Spinner } from '@/components/ui/spinner';
import { StatusDot } from '@/components/ui/status-dot';
import { RetryCallout } from '@/components/ui/callout';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { ChatRoutine, ChatRoutineDates } from '@madison/core/madison';
import { formatDateTime } from '@madison/core/madison/format';
import { browserTimeZone, type RoutineDraft } from './chat-api';
import { chatState, STATE_LABELS } from './chat-state';
import { strongestAttention, type Attention } from './conversation-attention';
import { DeletedChatsDialog } from './DeletedChatsDialog';
import { DeletedRoutinesDialog } from './DeletedRoutinesDialog';
import { useRoutineRuns, type Conversation } from './use-conversations';
import { useFolders, type ChatFolder, type FoldersApi } from './use-folders';
import { usePins, type PinsApi } from './use-pins';
import { RoutineCalendar } from './RoutineCalendar';
import { RoutineDialog } from './RoutineDialog';
import { RunWithDatesDialog } from './RunWithDatesDialog';
import { revealMotion } from '@/components/ui/motion';

const ROW = 'group flex h-8 items-center gap-1 rounded-sm pl-1.5 pr-0.5';
const ACTIVE_ROW = 'bg-muted-foreground/10 text-foreground';
const IDLE_ROW = 'text-muted-foreground hover:bg-accent hover:text-foreground';
const ROW_ACTION = 'text-muted-foreground hover:text-foreground';
/** Hidden until the row is hovered or focused, so they take no width from the name meanwhile. */
const ROW_ACTIONS = 'hidden shrink-0 group-focus-within:flex group-hover:flex has-data-[state=open]:flex';
const NESTED = 'ml-3 space-y-px border-l border-border py-px pl-1.5';
const DROP_TARGET = 'bg-accent ring-1 ring-ring';
const DRAG_TYPE = 'application/x-madison-conversations';

const draggedIds = (event: DragEvent): string[] => {
  try {
    const parsed: unknown = JSON.parse(event.dataTransfer.getData(DRAG_TYPE) || '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
};

/** Makes an element take dragged conversations; `over` lights it up while they hover it. */
function useDropTarget(onDrop: (ids: string[]) => void) {
  const [over, setOver] = useState(false);
  const carries = (event: DragEvent) => event.dataTransfer.types.includes(DRAG_TYPE);
  /** Some browsers only drop on an element that took both the enter and every move over it. */
  const accept = (event: DragEvent) => {
    if (!carries(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    setOver(true);
  };
  return {
    over,
    handlers: {
      onDragEnter: accept,
      onDragOver: accept,
      onDragLeave: (event: DragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      },
      onDrop: (event: DragEvent) => {
        if (!carries(event)) return;
        event.preventDefault();
        event.stopPropagation();
        setOver(false);
        const ids = draggedIds(event);
        if (ids.length > 0) onDrop(ids);
      },
    },
  };
}

type Listed = Conversation & Attention;

function RenameInput({
  title,
  label,
  onCommit,
  onCancel,
}: {
  title: string;
  label: string;
  onCommit: (title: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(title);
  return (
    <input
      autoFocus
      aria-label={label}
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onFocus={(event) => event.target.select()}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onCommit(value);
        if (event.key === 'Escape') onCancel();
      }}
      onBlur={() => onCommit(value)}
      className="min-w-0 flex-1 rounded-md border border-border bg-background px-1.5 py-1 text-sm text-foreground outline-hidden focus-visible:ring-1 focus-visible:ring-ring"
    />
  );
}

function PanelHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <SectionHeader className="shrink-0 justify-between pr-0.5">
      <h2 className="truncate">{title}</h2>
      <div className="flex items-center gap-0.5">{children}</div>
    </SectionHeader>
  );
}

/** "New …" leads its list as a row of its own, so the header keeps room for its name. */
function NewRow({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <div className="shrink-0 px-1.5 pt-1.5">
      <button type="button" onClick={onClick} className={`${ROW} ${IDLE_ROW} w-full gap-1.5 text-left text-sm`}>
        <Plus className="size-3.5 shrink-0" aria-hidden />
        {label}
      </button>
    </div>
  );
}

/** Replaces the Conversations header while conversations are picked: how many, delete them, or let go. */
function SelectionHeader({
  count,
  folders,
  onMove,
  onDelete,
  onClear,
}: {
  count: number;
  folders: ChatFolder[];
  onMove: (folderId: string | null) => void;
  onDelete: () => void;
  onClear: () => void;
}) {
  return (
    <SectionHeader className="shrink-0 justify-between pr-0.5">
      <h2 className="truncate tabular-nums">{count} selected</h2>
      <div className="flex items-center gap-0.5">
        {folders.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="font-sans normal-case">
                <FolderInput /> Move
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <MoveItems folders={folders} current={undefined} onMove={onMove} />
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <Button variant="ghost" size="sm" className="font-sans normal-case text-danger hover:text-danger" onClick={onDelete}>
          <Trash2 /> Delete
        </Button>
        <Button variant="ghost" size="icon-xs" aria-label="Clear selection" className={ROW_ACTION} onClick={onClear}>
          <X />
        </Button>
      </div>
    </SectionHeader>
  );
}

/** `current` undefined is a batch of conversations from anywhere: every folder is offered, and taking them out of one. */
function MoveItems({
  folders,
  current,
  onMove,
}: {
  folders: ChatFolder[];
  current: string | null | undefined;
  onMove: (folderId: string | null) => void;
}) {
  return (
    <>
      {folders
        .filter((folder) => folder.id !== current)
        .map((folder) => (
          <DropdownMenuItem key={folder.id} onSelect={() => onMove(folder.id)}>
            <Folder />
            {folder.name}
          </DropdownMenuItem>
        ))}
      {current !== null ? (
        <DropdownMenuItem onSelect={() => onMove(null)}>
          <FolderOutput />
          Remove from folder
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

/** The row's quick actions (`children`), then a menu for the rest; Rename and Delete always end it. */
function RowActions({
  name,
  children,
  menu,
  onEdit,
  onDelete,
}: {
  name: string;
  children?: ReactNode;
  menu?: ReactNode;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <div className={ROW_ACTIONS}>
      {children}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label={`More for ${name}`} title="More" className={ROW_ACTION}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        {/* Rename opens a field in the row; the menu must not take the focus back from it as it closes. */}
        <DropdownMenuContent align="end" onCloseAutoFocus={(event) => event.preventDefault()}>
          {menu}
          <DropdownMenuItem onSelect={onEdit}>
            <Pencil />
            Rename
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={onDelete}>
            <Trash2 />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function AttentionMark({ state, unread }: Attention) {
  if (!state && !unread) return null;
  const label = [state && STATE_LABELS[state], unread && 'New messages'].filter(Boolean).join(', ');
  return (
    <span title={label} className="flex min-w-5 shrink-0 items-center justify-center gap-1">
      {state === 'working' ? <Spinner /> : null}
      {state === 'waiting' ? <MessageCircleQuestion className="h-3.5 w-3.5 text-foreground" /> : null}
      {state === 'failed' ? <AlertCircle className="h-3.5 w-3.5 text-danger" /> : null}
      {state === 'stopped' ? <CircleStop className="h-3.5 w-3.5 text-muted-foreground" /> : null}
      {unread ? <span className="size-1.5 rounded-full bg-info" /> : null}
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** Which routine opened the chat; a clock when that routine runs on a schedule. */
function RoutineMark({ name, scheduled }: { name: string; scheduled: boolean }) {
  const Icon = scheduled ? CalendarClock : Repeat;
  return (
    <span title={`From routine ${name}`} className="flex shrink-0 items-center text-muted-foreground">
      <Icon className="h-3 w-3" />
      <span className="sr-only">From routine {name}</span>
    </span>
  );
}

/** The open/close button of a row that folds a list under it: a routine's runs, a folder's chats. */
function FoldButton({ open, title, onToggle, children }: { open: boolean; title?: string; onToggle: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      title={title}
      className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch text-left text-sm"
    >
      {children}
    </button>
  );
}

const NestedNote = ({ children }: { children: ReactNode }) => <p className="py-1.5 pl-5 text-sm text-muted-foreground">{children}</p>;

interface RowProps {
  activeId: string | null;
  routines: ChatRoutine[];
  /** Conversations ticked for a batch delete; every row shows its box while any is ticked. */
  picked: ReadonlySet<string>;
  folders: FoldersApi;
  pins: PinsApi;
  /** Puts chats in a folder, or takes them out with null. */
  file: (conversationIds: string[], folderId: string | null) => void;
  /** The folder whose New chat opened the draft; null when it came from the main New chat. */
  draftFolder: string | null;
  onCreateIn: (folderId: string) => void;
  renaming: string | null;
  setRenaming: (key: string | null) => void;
  onPick: (id: string, on: boolean) => void;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onMarkUnread: (id: string) => void;
  onMarkRead: (id: string) => void;
  onDelete: (conversation: Conversation) => void;
}

function ConversationRow({ conversation, row }: { conversation: Listed; row: RowProps }) {
  const active = conversation.id === row.activeId;
  const ticked = row.picked.has(conversation.id);
  const current = row.folders.folderOf(conversation.id);
  const pinned = row.pins.isPinned(conversation.id);
  const PinIcon = pinned ? PinOff : Pin;
  const renameKey = `conversation:${conversation.id}`;
  return (
    <li
      draggable={row.renaming !== renameKey}
      onDragStart={(event) => {
        /** A ticked chat carries the whole selection with it. */
        const ids = ticked ? [...row.picked] : [conversation.id];
        event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ids));
        event.dataTransfer.effectAllowed = 'move';
      }}
      className={`${ROW} ${active || ticked ? ACTIVE_ROW : IDLE_ROW}`}
    >
      {row.renaming === renameKey ? (
        <RenameInput
          title={conversation.title}
          label="Conversation name"
          onCommit={(title) => {
            row.onRename(conversation.id, title);
            row.setRenaming(null);
          }}
          onCancel={() => row.setRenaming(null)}
        />
      ) : (
        <>
          <span
            className={`${row.picked.size > 0 ? 'flex' : 'hidden group-focus-within:flex group-hover:flex'} w-5 shrink-0 items-center justify-center`}
          >
            <Checkbox
              aria-label={`Select ${conversation.title}`}
              checked={ticked}
              onCheckedChange={(state) => row.onPick(conversation.id, state === true)}
            />
          </span>
          {conversation.routineName ? (
            <RoutineMark
              name={conversation.routineName}
              scheduled={row.routines.some((one) => one.id === conversation.routineId && one.schedule !== null)}
            />
          ) : null}
          {pinned ? (
            <Pin aria-hidden className="h-3 w-3 shrink-0 text-muted-foreground group-focus-within:hidden group-hover:hidden" />
          ) : null}
          <button
            type="button"
            aria-current={active ? 'true' : undefined}
            onClick={() => row.onSelect(conversation.id)}
            className={`min-w-0 flex-1 self-stretch truncate text-left text-sm ${conversation.unread ? 'text-foreground' : ''}`}
          >
            {conversation.title}
          </button>
          <AttentionMark state={conversation.state} unread={conversation.unread} />
          <RowActions
            name={conversation.title}
            onEdit={() => row.setRenaming(renameKey)}
            onDelete={() => row.onDelete(conversation)}
            menu={
              <>
                {conversation.unread ? (
                  <DropdownMenuItem onSelect={() => row.onMarkRead(conversation.id)}>
                    <MailOpen />
                    Mark as read
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem onSelect={() => row.onMarkUnread(conversation.id)}>
                    <Mail />
                    Mark as unread
                  </DropdownMenuItem>
                )}
                {row.folders.folders.length > 0 ? (
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                      <FolderInput />
                      Move to folder
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      <MoveItems
                        folders={row.folders.folders}
                        current={current}
                        onMove={(folderId) => row.file([conversation.id], folderId)}
                      />
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                ) : null}
              </>
            }
          >
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`${pinned ? 'Unpin' : 'Pin'} ${conversation.title}`}
              title={pinned ? 'Unpin' : 'Pin to top'}
              className={ROW_ACTION}
              onClick={() => row.pins.toggle(conversation.id)}
            >
              <PinIcon />
            </Button>
          </RowActions>
        </>
      )}
    </li>
  );
}

/** A closed folder shows the strongest mark of the chats inside it, so a closed folder never hides a question. */
function FolderRow({
  folder,
  conversations,
  drafting,
  row,
}: {
  folder: ChatFolder;
  conversations: Listed[];
  drafting: boolean;
  row: RowProps;
}) {
  const renameKey = `folder:${folder.id}`;
  const Icon = folder.open ? FolderOpen : Folder;
  const drop = useDropTarget((ids) => row.file(ids, folder.id));
  return (
    <li {...drop.handlers} className={drop.over ? `rounded-sm ${DROP_TARGET}` : undefined}>
      <div className={`${ROW} ${IDLE_ROW}`}>
        {row.renaming === renameKey ? (
          <RenameInput
            title={folder.name}
            label="Folder name"
            onCommit={(name) => {
              row.folders.rename(folder.id, name);
              row.setRenaming(null);
            }}
            onCancel={() => row.setRenaming(null)}
          />
        ) : (
          <>
            <FoldButton open={folder.open} onToggle={() => row.folders.toggle(folder.id)}>
              <Icon className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{folder.name}</span>
            </FoldButton>
            {folder.open ? null : <AttentionMark {...strongestAttention(conversations)} />}
            <RowActions name={folder.name} onEdit={() => row.setRenaming(renameKey)} onDelete={() => row.folders.remove(folder.id)}>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`New chat in ${folder.name}`}
                title="New chat here"
                className={ROW_ACTION}
                onClick={() => row.onCreateIn(folder.id)}
              >
                <Plus />
              </Button>
            </RowActions>
          </>
        )}
      </div>
      {folder.open && (drafting || conversations.length > 0) ? (
        <ul aria-label={`Conversations in ${folder.name}`} className={`${NESTED} ${revealMotion}`}>
          {drafting ? <DraftRow /> : null}
          {conversations.map((conversation) => (
            <ConversationRow key={conversation.id} conversation={conversation} row={row} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** The empty chat New chat opened; its first message creates it. */
function DraftRow() {
  return (
    <li className={`${ROW} ${ACTIVE_ROW}`}>
      <button type="button" aria-current="true" className="min-w-0 flex-1 self-stretch truncate text-left text-sm">
        New chat
      </button>
    </li>
  );
}

function ConversationList({ conversations, drafting, ...row }: RowProps & { conversations: Listed[]; drafting: boolean }) {
  const { folders } = row.folders;
  /** Dropped anywhere outside a folder, chats leave their folder. */
  const unfile = useDropTarget((ids) => row.file(ids, null));
  if (conversations.length === 0 && folders.length === 0 && !drafting)
    return <p className="min-h-0 flex-1 px-3 py-2 text-sm text-muted-foreground">No conversations yet.</p>;
  /** A pinned chat sits at the top, out of its folder, until it is unpinned; it keeps its folder meanwhile. */
  const pinned = row.pins.pinned.flatMap((id) => conversations.find((one) => one.id === id) ?? []);
  const inFolder = (folderId: string | null) =>
    conversations.filter((one) => !row.pins.isPinned(one.id) && row.folders.folderOf(one.id) === folderId);
  /** A draft from a folder's New chat sits in that folder; from the main one, or if its folder is gone, at the top. */
  const draftInFolder = drafting && folders.some((folder) => folder.id === row.draftFolder);
  return (
    <ul {...unfile.handlers} className="min-h-0 flex-1 space-y-px overflow-y-auto p-1.5">
      {drafting && !draftInFolder ? <DraftRow /> : null}
      {pinned.length > 0 ? (
        <li>
          <ul
            aria-label="Pinned conversations"
            className={`space-y-px ${folders.length > 0 || inFolder(null).length > 0 ? 'mb-1.5 border-b border-border pb-1.5' : ''}`}
          >
            {pinned.map((conversation) => (
              <ConversationRow key={conversation.id} conversation={conversation} row={row} />
            ))}
          </ul>
        </li>
      ) : null}
      {folders.map((folder) => (
        <FolderRow
          key={folder.id}
          folder={folder}
          conversations={inFolder(folder.id)}
          drafting={draftInFolder && row.draftFolder === folder.id}
          row={row}
        />
      ))}
      {inFolder(null).map((conversation) => (
        <ConversationRow key={conversation.id} conversation={conversation} row={row} />
      ))}
    </ul>
  );
}

interface RoutineActions {
  onRun: (routine: ChatRoutine) => void;
  onRunWithDates: (routine: ChatRoutine) => void;
  onEdit: (routine: ChatRoutine) => void;
  onDelete: (routine: ChatRoutine) => void;
  onSetEnabled: (routine: ChatRoutine, enabled: boolean) => void;
}

function RoutineMenu({
  routine,
  onRunWithDates,
  onSetEnabled,
  onEdit,
  onDelete,
}: { routine: ChatRoutine } & Omit<RoutineActions, 'onRun'>) {
  return (
    <div className={ROW_ACTIONS}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label={`More for ${routine.name}`} className={ROW_ACTION}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => onRunWithDates(routine)}>Run once for a different period…</DropdownMenuItem>
          {routine.schedule ? (
            <DropdownMenuItem onSelect={() => onSetEnabled(routine, !routine.enabled)}>
              {routine.enabled ? 'Pause' : 'Resume'}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={() => onEdit(routine)}>Edit</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => onDelete(routine)}>
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** When the routine runs next, or that it is paused; a dot when its last run failed. */
function RoutineStatus({ routine }: { routine: ChatRoutine }) {
  const next =
    routine.schedule && routine.enabled && routine.nextRunAt
      ? `Next run ${formatDateTime({ iso: routine.nextRunAt, timeZone: browserTimeZone() })}`
      : routine.schedule
        ? 'Paused'
        : null;
  return (
    <>
      {routine.lastError ? (
        <span title={`Last run: ${routine.lastError}`} className="flex w-4 shrink-0 items-center justify-center">
          <StatusDot tone="warning" />
          <span className="sr-only">Last run: {routine.lastError}</span>
        </span>
      ) : null}
      {next ? (
        <span title={next} className="flex shrink-0 items-center text-muted-foreground">
          <Clock className="h-3 w-3" />
          <span className="sr-only">{next}</span>
        </span>
      ) : null}
    </>
  );
}

/** The chats a routine's runs opened, each named by when it started, since they all carry the routine's name; a click opens that chat. */
function RoutineRuns({
  routine,
  activeId,
  attentionOf,
  onSelect,
}: {
  routine: ChatRoutine;
  activeId: string | null;
  attentionOf: (run: Conversation) => Attention;
  onSelect: (id: string) => void;
}) {
  const { runs, failed, retry } = useRoutineRuns(routine.id);
  if (failed)
    return (
      <div className="py-1 pl-5">
        <RetryCallout onRetry={retry}>Madison couldn&apos;t load the runs.</RetryCallout>
      </div>
    );
  if (!runs) return <NestedNote>Loading runs…</NestedNote>;
  if (runs.length === 0) return <NestedNote>No runs yet.</NestedNote>;
  return (
    <ul aria-label={`Runs of ${routine.name}`} className={NESTED}>
      {runs.map((run) => {
        const active = run.id === activeId;
        return (
          <li key={run.id} className={`${ROW} ${active ? ACTIVE_ROW : IDLE_ROW}`}>
            <button
              type="button"
              aria-current={active ? 'true' : undefined}
              title={run.title}
              onClick={() => onSelect(run.id)}
              className="min-w-0 flex-1 self-stretch truncate text-left text-sm"
            >
              {formatDateTime({ iso: run.createdAt, timeZone: browserTimeZone() })}
            </button>
            <AttentionMark {...attentionOf(run)} />
          </li>
        );
      })}
    </ul>
  );
}

/** The name opens the routine's runs under it; running it is the play button, so looking at its runs never starts one. */
function RoutineRow({
  routine,
  actions,
  activeId,
  attentionOf,
  onSelect,
}: {
  routine: ChatRoutine;
  actions: RoutineActions;
  activeId: string | null;
  attentionOf: (run: Conversation) => Attention;
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <div className={`${ROW} ${IDLE_ROW}`}>
        <FoldButton open={open} title={routine.prompt} onToggle={() => setOpen((shown) => !shown)}>
          <ChevronRight className={`size-3.5 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />
          <span className="truncate">{routine.name}</span>
        </FoldButton>
        <RoutineStatus routine={routine} />
        <RoutineMenu
          routine={routine}
          onRunWithDates={actions.onRunWithDates}
          onSetEnabled={actions.onSetEnabled}
          onEdit={actions.onEdit}
          onDelete={actions.onDelete}
        />
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Run ${routine.name}`}
          title="Run now"
          className={ROW_ACTION}
          onClick={() => actions.onRun(routine)}
        >
          <Play />
        </Button>
      </div>
      {open ? (
        <div className={revealMotion}>
          <RoutineRuns routine={routine} activeId={activeId} attentionOf={attentionOf} onSelect={onSelect} />
        </div>
      ) : null}
    </li>
  );
}

function RoutineList({
  routines,
  ...row
}: {
  routines: ChatRoutine[];
  actions: RoutineActions;
  activeId: string | null;
  attentionOf: (run: Conversation) => Attention;
  onSelect: (id: string) => void;
}) {
  if (routines.length === 0) return <p className="px-3 py-2 text-sm text-muted-foreground">No routines yet.</p>;
  return (
    <ul className="max-h-80 space-y-px overflow-y-auto p-1.5">
      {routines.map((routine) => (
        <RoutineRow key={routine.id} routine={routine} {...row} />
      ))}
    </ul>
  );
}

export function ConversationSidebar({
  userId,
  conversations,
  activeId,
  drafting,
  routines,
  width,
  onCreate,
  onSelect,
  onRename,
  onMarkUnread,
  onMarkRead,
  onDelete,
  onRunRoutine,
  onCreateRoutine,
  onEditRoutine,
  onDeleteRoutine,
  onSetRoutineEnabled,
}: {
  /** Whose folders this browser shows. */
  userId: string;
  conversations: Listed[];
  activeId: string | null;
  drafting: boolean;
  routines: ChatRoutine[];
  width: ResizableWidth;
  onCreate: () => void;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onMarkUnread: (id: string) => void;
  onMarkRead: (id: string) => void;
  onDelete: (ids: string[]) => void;
  onRunRoutine: (routine: ChatRoutine, dates?: ChatRoutineDates) => Promise<unknown>;
  onCreateRoutine: (draft: RoutineDraft) => Promise<unknown>;
  onEditRoutine: (id: string, draft: RoutineDraft) => Promise<unknown>;
  onDeleteRoutine: (id: string) => void;
  onSetRoutineEnabled: (routine: ChatRoutine, enabled: boolean) => void;
}) {
  const [deleting, setDeleting] = useState<
    { kind: 'conversation'; item: Conversation } | { kind: 'conversations'; ids: string[] } | { kind: 'routine'; item: ChatRoutine } | null
  >(null);
  const [pickedIds, setPickedIds] = useState<ReadonlySet<string>>(() => new Set());
  /** Only conversations still listed: one deleted elsewhere drops out of the selection. */
  const picked = new Set(conversations.filter((conversation) => pickedIds.has(conversation.id)).map((conversation) => conversation.id));
  const pick = (id: string, on: boolean) =>
    setPickedIds((before) => {
      const next = new Set(before);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  /** `null` is closed; `{ routine: null }` is a new routine. */
  const [editing, setEditing] = useState<{ routine: ChatRoutine | null } | null>(null);
  const [redating, setRedating] = useState<ChatRoutine | null>(null);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [routineTrashOpen, setRoutineTrashOpen] = useState(false);
  const folders = useFolders(userId);
  const pins = usePins(userId);
  const [renaming, setRenaming] = useState<string | null>(null);
  const createFolder = () => setRenaming(`folder:${folders.create('New folder')}`);
  /** Putting a chat in a folder unpins it and opens the folder, so it shows where it went. */
  const file = (ids: string[], folderId: string | null) => {
    folders.move(ids, folderId);
    if (folderId === null) return;
    pins.unpin(ids);
    folders.expand(folderId);
  };
  /** The folder a draft was opened from, and the chats listed then: the first new one to open is the draft's, and goes in that folder. */
  const [draftFolder, setDraftFolder] = useState<{ folderId: string; known: ReadonlySet<string> } | null>(null);
  if (draftFolder && !drafting) {
    setDraftFolder(null);
    if (activeId && !draftFolder.known.has(activeId)) file([activeId], draftFolder.folderId);
  }
  const createIn = (folderId: string) => {
    setDraftFolder({ folderId, known: new Set(conversations.map((conversation) => conversation.id)) });
    folders.expand(folderId);
    onCreate();
  };

  const confirmDelete = () => {
    if (deleting?.kind === 'conversation') onDelete([deleting.item.id]);
    if (deleting?.kind === 'conversations') {
      onDelete(deleting.ids);
      setPickedIds(new Set());
    }
    if (deleting?.kind === 'routine') onDeleteRoutine(deleting.item.id);
    setDeleting(null);
  };

  return (
    <aside
      aria-label="Conversations"
      style={{ width: width.width }}
      className="relative hidden shrink-0 flex-col border-r border-border bg-card md:flex"
    >
      <ResizeHandle edge="right" label="Resize conversations" panel={width} />
      {picked.size > 0 ? (
        <SelectionHeader
          count={picked.size}
          folders={folders.folders}
          onMove={(folderId) => {
            file([...picked], folderId);
            setPickedIds(new Set());
          }}
          onDelete={() => setDeleting({ kind: 'conversations', ids: [...picked] })}
          onClear={() => setPickedIds(new Set())}
        />
      ) : (
        <PanelHeader title="Conversations">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Deleted conversations"
            title="Deleted"
            className={ROW_ACTION}
            onClick={() => setTrashOpen(true)}
          >
            <Trash2 />
          </Button>
          <Button variant="ghost" size="icon-xs" aria-label="New folder" title="New folder" className={ROW_ACTION} onClick={createFolder}>
            <FolderPlus />
          </Button>
        </PanelHeader>
      )}
      {picked.size === 0 ? (
        <NewRow
          label="New chat"
          onClick={() => {
            setDraftFolder(null);
            onCreate();
          }}
        />
      ) : null}
      <ConversationList
        folders={folders}
        pins={pins}
        file={file}
        draftFolder={draftFolder?.folderId ?? null}
        onCreateIn={createIn}
        renaming={renaming}
        setRenaming={setRenaming}
        picked={picked}
        onPick={pick}
        conversations={conversations}
        activeId={activeId}
        drafting={drafting}
        routines={routines}
        onSelect={onSelect}
        onRename={onRename}
        onMarkUnread={onMarkUnread}
        onMarkRead={onMarkRead}
        onDelete={(item) => setDeleting({ kind: 'conversation', item })}
      />
      <section aria-label="Routines" className="shrink-0 border-t border-border">
        <PanelHeader title="Routines">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Routine calendar"
            title="Calendar"
            className={ROW_ACTION}
            onClick={() => setCalendarOpen(true)}
          >
            <CalendarDays />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Deleted routines"
            title="Deleted"
            className={ROW_ACTION}
            onClick={() => setRoutineTrashOpen(true)}
          >
            <Trash2 />
          </Button>
        </PanelHeader>
        <NewRow label="New routine" onClick={() => setEditing({ routine: null })} />
        <RoutineList
          routines={routines}
          activeId={activeId}
          attentionOf={(run) =>
            conversations.find((conversation) => conversation.id === run.id) ?? { state: chatState(run), unread: false }
          }
          onSelect={onSelect}
          actions={{
            onRun: (routine) => void onRunRoutine(routine).catch(() => {}),
            onRunWithDates: setRedating,
            onEdit: (routine) => setEditing({ routine }),
            onDelete: (item) => setDeleting({ kind: 'routine', item }),
            onSetEnabled: onSetRoutineEnabled,
          }}
        />
      </section>
      {editing ? (
        <RoutineDialog
          key={editing.routine?.id ?? 'new'}
          routine={editing.routine}
          onSave={(draft) => (editing.routine ? onEditRoutine(editing.routine.id, draft) : onCreateRoutine(draft))}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {calendarOpen ? (
        <RoutineCalendar
          routines={routines}
          onOpenRoutine={(routine) => {
            setCalendarOpen(false);
            setEditing({ routine });
          }}
          onClose={() => setCalendarOpen(false)}
        />
      ) : null}
      {trashOpen ? <DeletedChatsDialog onClose={() => setTrashOpen(false)} /> : null}
      {routineTrashOpen ? <DeletedRoutinesDialog onClose={() => setRoutineTrashOpen(false)} /> : null}
      {redating ? (
        <RunWithDatesDialog routine={redating} onRun={(dates) => onRunRoutine(redating, dates)} onClose={() => setRedating(null)} />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={
          deleting?.kind === 'routine'
            ? 'Delete routine?'
            : deleting?.kind === 'conversations'
              ? `Delete ${deleting.ids.length === 1 ? '1 conversation' : `${deleting.ids.length} conversations`}?`
              : 'Delete conversation?'
        }
        description={
          deleting?.kind === 'routine'
            ? `"${deleting.item.name}" stops running and moves to Deleted, where anyone can restore it for 30 days; conversations it started stay.`
            : deleting?.kind === 'conversations'
              ? 'They move to Deleted, where you can restore them for 30 days.'
              : deleting
                ? `"${deleting.item.title}" moves to Deleted, where you can restore it for 30 days.`
                : undefined
        }
        confirmLabel="Delete"
        onConfirm={confirmDelete}
      />
    </aside>
  );
}
