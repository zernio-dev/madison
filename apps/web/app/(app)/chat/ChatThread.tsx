'use client';

import 'streamdown/styles.css';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { LucideIcon } from 'lucide-react';
import { AlertCircle, CircleStop, ListChecks, Pencil } from '@/components/ui/icons';
import { MessageCircleQuestion } from '@/components/shell/madison-icons';
import { LiveCat } from '@/components/shell/LiveCat';
import { Button } from '@/components/ui/button';
import { CalendarClock } from '@/components/ui/icons';
import type { ChatContentBlock, ChatResolution } from '@madison/core/madison';
import { Attachment, AttachmentInfo, AttachmentPreview, Attachments, type AttachmentData } from '@/components/ai-elements/attachments';
import { Conversation, ConversationContent, ConversationEmptyState, ConversationScrollButton } from '@/components/ai-elements/conversation';
import { Message, MessageContent, MessageResponse } from '@/components/ai-elements/message';
import { Reasoning, ReasoningContent, ReasoningTrigger } from '@/components/ai-elements/reasoning';
import { Shimmer } from '@/components/ai-elements/shimmer';
import { Callout } from '@/components/ui/callout';
import { ErrorState } from '@/components/ui/empty-state';
import { ContactSupport } from '@/components/ui/wait-status';
import { useAccess } from '../access';
import type { OnSignedIn } from '../claude-login/claude-login-api';
import { ClaudeLoginCard } from '../claude-login/ClaudeLoginCard';
import { isScheduledCheck } from '@madison/core/madison/chat/routine-message';
import { ownerText } from '@madison/errors';
import { isPausedText } from '@madison/errors/paused';
import { useLasting } from '@/hooks/use-lasting';
import { cn } from '@/libs/utils/cn';
import { useSteadyValue } from '../use-steady-value';
import { CatalogText } from './CatalogMenu';
import { clockText, STATE_LABELS, type ChatState, type TurnTime } from './chat-state';
import { MessageEditor } from './MessageEditor';
import { RequestCard } from './RequestCard';
import { isStep, ToolSteps } from './ToolCall';
import { sentImagePreviews } from './sent-images';
import { SentFiles } from './SentFiles';
import { SubagentsMarker } from './SubagentsMarker';
import { WorkingMark } from './WorkingMark';
import {
  describeStep,
  failedMessage,
  isReason,
  loginFailure,
  openFix,
  permissionStates,
  waitingOnBackground,
  type ChatImage,
  type PermissionStates,
  type Transcript,
  type TranscriptItem,
} from './transcript';

export type OutgoingMessage = Pick<Extract<TranscriptItem, { kind: 'user' }>, 'messageId' | 'text' | 'images' | 'files' | 'planMode'>;

/** Editing a sent message: only while Madison is not answering and nothing waits to go out. */
export interface MessageEdit {
  allowed: boolean;
  /** Takes the chat back to before the message and sends `text`; false when the chat could not go back. */
  save: (messageId: string, text: string) => Promise<boolean>;
}

/** A line of this page alone, after the entry `after`. */
type ChatNote = { after: number; message: string };

const ENTERS = 'animate-in fade-in-0 slide-in-from-bottom-1 duration-300 ease-out motion-reduce:animate-none';
/** Each step stays up this long, so a quick one between two others does not flash past. */
const STEP_MIN_MS = 1500;
/** Words fade up one after another, spread over at most this long, so bursts of streamed text read as a steady flow. */
const STREAMED_WORDS = { animation: 'blurIn', duration: 350, easing: 'ease-out', sep: 'word', stagger: 25, maxBacklogMs: 600 } as const;

function describeImage({ mediaType, bytes }: ChatImage): string {
  const format = mediaType.replace('image/', '').toUpperCase();
  const size = bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `Image attached (${format}, ${size})`;
}

/** Where a chat's image is shown from: a signed-in route of this app, which asks madison-agentd on this computer for it. */
const chatImageUrl = ({ sessionId, messageId, index }: { sessionId: string; messageId: string; index: number }) =>
  `/api/chat/sessions/${encodeURIComponent(sessionId)}/images/${encodeURIComponent(messageId)}/${index}`;

/** An image that Madison kept, once the message is in the chat. */
const keptImage = (sessionId: string | null, { messageId, seq }: { messageId: string; seq: number }, index: number) =>
  sessionId && Number.isFinite(seq) ? chatImageUrl({ sessionId, messageId, index }) : null;

/**
 * Whoever attached the images still sees them in this tab. Otherwise an image that Madison kept (`stored`) comes
 * from the route, so it shows after a reload and in another tab; one that is not kept shows what the event has: type and size.
 */
function UserImages({ sessionId, messageId, images }: { sessionId: string | null; messageId: string; images: ChatImage[] }) {
  const previews = sentImagePreviews(messageId);
  const kept: AttachmentData[] =
    previews.length > 0
      ? previews.map((url) => ({ id: url, type: 'file', url, mediaType: 'image/*', filename: 'Attached image' }))
      : images.map((image, index) => ({
          id: String(index),
          type: 'file',
          url: image.stored && sessionId ? chatImageUrl({ sessionId, messageId, index }) : '',
          mediaType: image.mediaType,
          filename: image.stored && sessionId ? 'Attached image' : describeImage(image),
        }));
  return (
    <Attachments variant={kept.some((data) => data.type === 'file' && data.url) ? 'grid' : 'inline'}>
      {kept.map((data) => (
        <Attachment key={data.id} data={data}>
          <AttachmentPreview />
          <AttachmentInfo />
        </Attachment>
      ))}
    </Attachments>
  );
}

function AssistantBlock({
  block,
  toolResults,
  permissions,
}: {
  block: ChatContentBlock;
  toolResults: Transcript['toolResults'];
  permissions: PermissionStates;
}) {
  if (block.type === 'text') return block.text.trim() ? <MessageResponse>{block.text}</MessageResponse> : null;
  if (block.type === 'tool_use') return <ToolSteps blocks={[block]} toolResults={toolResults} permissions={permissions} />;
  if (block.type !== 'thinking' || !block.thinking.trim()) return null;
  return (
    <Reasoning defaultOpen={false}>
      <ReasoningTrigger getThinkingMessage={() => <p>Thought process</p>} />
      <ReasoningContent>{block.thinking}</ReasoningContent>
    </Reasoning>
  );
}

type ToolUse = Extract<ChatContentBlock, { type: 'tool_use' }>;
type BlockRun = { steps: ToolUse[]; at: number } | { block: ChatContentBlock; at: number };

/** Tool steps in a row become one run; an empty text block between two of them does not break it. */
function blockRuns(blocks: ChatContentBlock[]): BlockRun[] {
  const runs: BlockRun[] = [];
  blocks.forEach((block, at) => {
    const last = runs.at(-1);
    if (isStep(block) && last && 'steps' in last) last.steps.push(block);
    else if (isStep(block)) runs.push({ steps: [block], at });
    else if (block.type === 'text' && !block.text.trim() && last && 'steps' in last) return;
    else runs.push({ block, at });
  });
  return runs;
}

function AssistantBlocks({
  blocks,
  toolResults,
  permissions,
}: {
  blocks: ChatContentBlock[];
  toolResults: Transcript['toolResults'];
  permissions: PermissionStates;
}) {
  return blockRuns(blocks).map((run) =>
    'steps' in run ? (
      <ToolSteps key={run.at} blocks={run.steps} toolResults={toolResults} permissions={permissions} />
    ) : (
      <AssistantBlock key={run.at} block={run.block} toolResults={toolResults} permissions={permissions} />
    ),
  );
}

type TryAgain = () => Promise<void>;
/** A failure that an owner can repair: the field of the key opens here, the model in Settings, or the button does it (`onPress`). */
export type ChatFix =
  | { label: string; onOpen: () => void }
  | { label: string; href: string; /** A page of another site. */ opensTab?: boolean }
  | { label: string; onPress: () => Promise<void> };

function FixButton({ fix }: { fix: ChatFix }) {
  if ('href' in fix)
    return (
      <Button asChild size="sm" variant="outline">
        <Link href={fix.href} {...(fix.opensTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
          {fix.label}
        </Link>
      </Button>
    );
  if ('onPress' in fix) return <WaitButton onPress={fix.onPress}>{fix.label}</WaitButton>;
  return (
    <Button type="button" size="sm" variant="outline" onClick={fix.onOpen}>
      {fix.label}
    </Button>
  );
}

function WaitButton({ onPress, children }: { onPress: () => Promise<void>; children: string }) {
  const [waiting, setWaiting] = useState(false);
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      loading={waiting}
      disabled={waiting}
      onClick={() => {
        setWaiting(true);
        void onPress().finally(() => setWaiting(false));
      }}
    >
      {children}
    </Button>
  );
}

/** `failed`: the turn ended with it, so it is the reason. */
function ErrorNote({
  failed,
  fix = null,
  onTryAgain = null,
  children,
}: {
  failed: boolean;
  fix?: ChatFix | null;
  onTryAgain?: TryAgain | null;
  children: string;
}) {
  const paused = isPausedText(children);
  return (
    <Callout
      tone="danger"
      title={failed ? STATE_LABELS.failed : undefined}
      // Beside the text, two buttons leave a phone one word a line. "Try again" can come later than the first one, which must not move then.
      actionBelow={fix !== null || paused}
      action={
        fix || onTryAgain || paused ? (
          <div className="flex flex-wrap gap-2">
            {fix ? <FixButton fix={fix} /> : null}
            {paused ? <ContactSupport /> : null}
            {onTryAgain ? <WaitButton onPress={onTryAgain}>Try again</WaitButton> : null}
          </div>
        ) : undefined
      }
    >
      <MessageResponse>{children}</MessageResponse>
    </Callout>
  );
}

function TurnEnd({ item, onTryAgain }: { item: Extract<TranscriptItem, { kind: 'turn' }>; onTryAgain: TryAgain | null }) {
  if (item.status === 'error')
    return (
      <ErrorNote failed onTryAgain={onTryAgain}>
        Madison stopped before the answer was complete. Send your message again.
      </ErrorNote>
    );
  return item.status === 'interrupted' ? <StateWord icon={CircleStop}>{STATE_LABELS.stopped}</StateWord> : null;
}

function StateWord({ icon: Icon, live = false, children }: { icon: LucideIcon; live?: boolean; children: string }) {
  return (
    <p className={cn('flex h-5 items-center gap-2 text-xs text-muted-foreground', live && ENTERS)} role={live ? 'status' : undefined}>
      <Icon className="size-4 shrink-0" aria-hidden />
      {children}
    </p>
  );
}

function UserEntry({
  item,
  edit,
  sessionId,
}: {
  item: Extract<TranscriptItem, { kind: 'user' }>;
  edit: MessageEdit | null;
  sessionId: string | null;
}) {
  const [editing, setEditing] = useState(false);
  // The message this tab is still sending has no place in the log yet, so there is nothing to go back to.
  const editable = Number.isFinite(item.seq);
  if (editing && edit && editable) {
    return (
      <Message from="user">
        <MessageEditor
          text={item.text}
          imageCount={item.images.length}
          fileCount={item.files?.length}
          onCancel={() => setEditing(false)}
          onSave={(text) => edit.save(item.messageId, text)}
        />
      </Message>
    );
  }
  return (
    <Message from="user">
      <MessageContent>
        {item.planMode ? (
          <p className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-muted-foreground">
            <ListChecks className="h-3 w-3" /> Plan
          </p>
        ) : null}
        {isScheduledCheck(item.text) ? (
          <p className="flex items-center gap-1 text-2xs text-muted-foreground">
            <CalendarClock className="h-3 w-3" /> Scheduled
          </p>
        ) : null}
        {item.text ? <CatalogText text={item.text} className="whitespace-pre-wrap break-words" /> : null}
        {item.files ? (
          <SentFiles
            files={item.files}
            imageUrl={(index) => sentImagePreviews(item.messageId)[index] ?? keptImage(sessionId, item, index)}
          />
        ) : item.images.length > 0 ? (
          <UserImages sessionId={sessionId} messageId={item.messageId} images={item.images} />
        ) : null}
      </MessageContent>
      {edit && editable && edit.allowed ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Edit message"
          title="Edit message"
          onClick={() => setEditing(true)}
          className="-mt-1 ml-auto text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <Pencil />
        </Button>
      ) : null}
    </Message>
  );
}

/** Whom the call of this card acts for: the person that the card names (null: nobody). An older card says nothing: then it is who sent the last message before it. */
const askedBy = (transcript: Transcript, { request, seq }: Extract<TranscriptItem, { kind: 'request' }>): string | null => {
  if (request.kind === 'permission' && request.actsFor !== undefined) return request.actsFor;
  const message = transcript.items.findLast((item) => item.kind === 'user' && item.seq < seq);
  return message?.kind === 'user' ? message.userEmail : null;
};

function Entry({
  item,
  transcript,
  permissions,
  respondingTo,
  onRespond,
  edit,
  onSignedIn,
  onTryAgain,
  fix,
  owner,
  cloud,
  ofSetup,
  sessionId,
  failed,
}: {
  item: TranscriptItem;
  transcript: Transcript;
  permissions: PermissionStates;
  respondingTo: string | null;
  onRespond: (requestId: string, resolution: ChatResolution) => void;
  edit: MessageEdit | null;
  /** Sends the message that failed for the login again; null on a card that is not the newest entry. */
  onSignedIn: OnSignedIn | null;
  /** Sends the message whose turn failed once more; null on every other entry. */
  onTryAgain: TryAgain | null;
  /** What an owner can change after the failure at the end of the chat; null on every other entry. */
  fix: ChatFix | null;
  /** The reader can change the key and the model. */
  owner: boolean;
  /** A hosted Madison: there the button of `fix` has the field of the key. */
  cloud: boolean;
  /** The set-up is not done: Settings is closed, and the button of `fix` offers the providers with their keys. */
  ofSetup: boolean;
  sessionId: string | null;
  /** This entry is the reason why its turn failed. */
  failed: boolean;
}) {
  if (item.kind === 'user') return <UserEntry item={item} edit={edit} sessionId={sessionId} />;
  if (item.kind === 'assistant') {
    const streaming = assistantIds(item)
      .map((id) => transcript.streaming[id] ?? '')
      .join('');
    return (
      <Message from="assistant" aria-live={streaming ? 'polite' : undefined}>
        <MessageContent className="w-full">
          <AssistantBlocks blocks={item.blocks} toolResults={transcript.toolResults} permissions={permissions} />
          {streaming ? (
            <MessageResponse isAnimating animated={STREAMED_WORDS}>
              {streaming}
            </MessageResponse>
          ) : null}
        </MessageContent>
      </Message>
    );
  }
  if (item.kind === 'request') {
    return (
      <Message from="assistant">
        <RequestCard
          request={item.request}
          askedBy={askedBy(transcript, item)}
          outcome={item.outcome}
          pending={respondingTo === item.request.requestId}
          onRespond={(resolution) => onRespond(item.request.requestId, resolution)}
        />
      </Message>
    );
  }
  if (item.kind === 'login')
    return (
      <div className="space-y-2">
        {failed ? <StateWord icon={AlertCircle}>{STATE_LABELS.failed}</StateWord> : null}
        <ClaudeLoginCard login={item.login} past={onSignedIn === null} onSignedIn={onSignedIn ?? undefined} />
      </div>
    );
  if (item.kind === 'turn') return <TurnEnd item={item} onTryAgain={onTryAgain} />;
  if (item.kind === 'info') return <Callout tone="info">{item.message}</Callout>;
  return (
    <ErrorNote failed={failed} fix={fix} onTryAgain={onTryAgain}>
      {owner ? ownerText(item.message, { at: ofSetup ? 'setup' : cloud && fix ? 'key' : 'page' }) : item.message}
    </ErrorNote>
  );
}

/** Stable across the step that turns a live message into a stored one, so React keeps its node instead of remounting it. */
function entryKey(item: TranscriptItem): string {
  if (item.kind === 'user' || item.kind === 'assistant') return `${item.kind}-${item.messageId}`;
  return `${item.kind}-${item.seq}`;
}

/** Stored entries, then messages still streaming that no stored block has opened yet, then the message this tab is sending. */
function threadEntries({
  transcript,
  outgoing,
  note,
}: {
  transcript: Transcript;
  outgoing: OutgoingMessage | null;
  note: ChatNote | null;
}): TranscriptItem[] {
  const opened = new Set(transcript.items.flatMap((item) => (item.kind === 'assistant' ? [item.messageId] : [])));
  const streamingOnly = Object.entries(transcript.streaming)
    .filter(([messageId, text]) => text && !opened.has(messageId))
    .map(([messageId]): TranscriptItem => ({ kind: 'assistant', seq: Number.POSITIVE_INFINITY, messageId, blocks: [] }));
  const sending: TranscriptItem[] = outgoing ? [{ kind: 'user', seq: Number.POSITIVE_INFINITY, userEmail: null, ...outgoing }] : [];
  // The sign-in card or the error line before it already says why that turn failed.
  const shown = transcript.items.filter(
    (item, index) =>
      item.kind !== 'turn' || item.status === 'interrupted' || (item.status === 'error' && !isReason(transcript.items[index - 1])),
  );
  const at = note ? shown.filter(({ seq }) => seq <= note.after).length : 0;
  // Between two stored entries.
  if (note) shown.splice(at, 0, { kind: 'info', seq: note.after + 0.5, message: note.message });
  return mergeAssistantRuns([...shown, ...streamingOnly, ...sending]);
}

const reasons = ({ items }: Transcript): ReadonlySet<number> =>
  new Set(
    items.flatMap((item, index) =>
      item.kind === 'turn' && item.status === 'error' && isReason(items[index - 1]) ? [items[index - 1].seq] : [],
    ),
  );

type AssistantItem = Extract<TranscriptItem, { kind: 'assistant' }>;
/** Madison's messages in a row read as one answer: a turn sends each tool call as its own message. */
type MergedAssistant = AssistantItem & { mergedIds?: string[] };
const assistantIds = (item: MergedAssistant) => item.mergedIds ?? [item.messageId];

/** Keeps the first message's id and seq, so the merged entry keeps its key and its node as messages join it. */
function mergeAssistantRuns(items: TranscriptItem[]): TranscriptItem[] {
  const merged: TranscriptItem[] = [];
  for (const item of items) {
    const last = merged.at(-1);
    if (item.kind === 'assistant' && last?.kind === 'assistant') {
      const joined: MergedAssistant = {
        ...last,
        blocks: [...last.blocks, ...item.blocks],
        mergedIds: [...assistantIds(last), item.messageId],
      };
      merged[merged.length - 1] = joined;
    } else {
      merged.push(item);
    }
  }
  return merged;
}

/** A chat that waits in the line for so long says why. */
const LONG_STEP_MS = 15 * 1000;
const CLOUD_LINE = 'Madison works in other chats of this workspace now. This one starts by itself when one of them ends.';

/** The one line of a chat that works: the time so far, once the message is stored, and the step when it has plain words. `slowText`: said under it after a while. */
function Working({
  time,
  clockAhead,
  step,
  slowText,
  className,
}: {
  time: TurnTime | null;
  clockAhead: number;
  step: string | null;
  slowText: string | null;
  className?: string;
}) {
  return (
    <div className={cn('space-y-1', ENTERS, className)} role="status">
      <div className="flex h-5 items-center gap-2 text-xs text-muted-foreground">
        <WorkingMark className="size-5" />
        <Shimmer as="span" className="shrink-0">
          {STATE_LABELS.working}
        </Shimmer>
        {time ? <TurnClock time={time} clockAhead={clockAhead} /> : null}
        {step ? <span className="min-w-0 truncate">{step}</span> : null}
      </div>
      {slowText ? <LongStep>{slowText}</LongStep> : null}
    </div>
  );
}

/** Not for a screen reader, which would say each second. */
function TurnClock({ time: { since, paused }, clockAhead }: { time: TurnTime; clockAhead: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span aria-hidden className="shrink-0 tabular-nums">
      {clockText(now - clockAhead - since - paused)}
    </span>
  );
}

function LongStep({ children }: { children: string }) {
  return useLasting(true, LONG_STEP_MS) ? <p className="text-xs text-muted-foreground">{children}</p> : null;
}

function ThreadLoading() {
  return (
    <div
      className="flex flex-1 items-center justify-center animate-in fade-in-0 fill-mode-both duration-500 [animation-delay:200ms]"
      role="status"
      aria-label="Loading the conversation"
    >
      <WorkingMark className="size-8" />
    </div>
  );
}

export function ChatThread({
  transcript,
  state,
  clockAhead = 0,
  loading,
  onReload = null,
  liveSince,
  outgoing,
  respondingTo,
  onRespond,
  edit = null,
  onSignedIn = null,
  onTryAgain = null,
  fix = null,
  note = null,
  owner = false,
  sessionId = null,
  cloud = false,
  ofSetup = false,
}: {
  transcript: Transcript;
  /** What the chat does now: the same value as in the list of chats. */
  state: ChatState;
  /** How far this computer's clock is ahead of the server's, in ms. */
  clockAhead?: number;
  loading: boolean;
  /** Set when the history did not load: a chat with messages must not look like a new one. */
  onReload?: (() => void) | null;
  /** Entries after this seq arrived while the conversation was open and slide in; the history it loaded with does not. */
  liveSince: number;
  /** The message this tab is sending, until the stream delivers it. */
  outgoing: OutgoingMessage | null;
  respondingTo: string | null;
  onRespond: (requestId: string, resolution: ChatResolution) => void;
  edit?: MessageEdit | null;
  /** Sends the failed message again from the newest login card, once the login works. */
  onSignedIn?: OnSignedIn | null;
  /** Sends the last message once more when its turn failed and did nothing (`failedMessage`). */
  onTryAgain?: TryAgain | null;
  /** What an owner can change after the failure at the end of the chat (`openFix`). */
  fix?: ChatFix | null;
  /** What a press in this chat changed. */
  note?: ChatNote | null;
  /** The reader can change the key and the model: an error says so. */
  owner?: boolean;
  /** The chat shown: where its stored images are fetched from. */
  sessionId?: string | null;
  /** A hosted Madison: each answer starts the workspace's own computer first, which takes a while. */
  cloud?: boolean;
  /** The set-up is not done: Settings is closed. */
  ofSetup?: boolean;
}) {
  const { canChat } = useAccess();
  const step = useSteadyValue(state === 'working' ? describeStep(transcript) : null, STEP_MIN_MS, sessionId);
  if (loading && !outgoing) return <ThreadLoading />;
  if (onReload && !outgoing)
    return (
      <div className="flex flex-1 items-center justify-center">
        <ErrorState message="This conversation did not load" onRetry={onReload} retryLabel="Try again" />
      </div>
    );
  const entries = threadEntries({ transcript, outgoing, note });
  const failures = reasons(transcript);
  const permissions = permissionStates(transcript.items);
  const openLogin = outgoing ? null : loginFailure(transcript);
  const openFailure = outgoing ? null : failedMessage(transcript, { now: Date.now() - clockAhead });
  const toFix = outgoing ? null : openFix(transcript);
  // Only while the turn runs: a list the log left behind (a turn that never ended) is not shown on an idle chat.
  const subagents = state === 'working' || state === 'waiting' ? transcript.subagents : null;
  if (entries.length === 0 && !state) {
    // Takes only the height that the message box leaves: with many files the box is tall, and its Send must stay on the page.
    return (
      <ConversationEmptyState
        icon={<LiveCat className="size-14" />}
        title={canChat ? 'Start a conversation with Madison' : 'No conversation is open'}
        description=""
        className="min-h-0 flex-1 overflow-hidden"
      />
    );
  }

  return (
    <Conversation className="min-h-0" aria-label="Messages">
      <ConversationContent className="mx-auto w-full max-w-3xl gap-4 p-(--size-page-gutter)">
        {entries.map((item, index) => (
          <div
            key={entryKey(item)}
            className={cn(
              item.seq > liveSince && ENTERS,
              index > 0 && (item.kind === 'user') !== (entries[index - 1].kind === 'user') && 'mt-2',
            )}
          >
            <Entry
              item={item}
              transcript={transcript}
              permissions={permissions}
              respondingTo={respondingTo}
              onRespond={onRespond}
              edit={edit}
              onSignedIn={openLogin?.seq === item.seq ? onSignedIn : null}
              onTryAgain={openFailure?.seq === item.seq ? onTryAgain : null}
              fix={toFix?.seq === item.seq ? fix : null}
              owner={owner}
              cloud={cloud}
              ofSetup={ofSetup}
              sessionId={sessionId}
              failed={failures.has(item.seq)}
            />
          </div>
        ))}
        {onReload ? (
          // The message on its way stays on screen: what became of it is in the chat that did not load.
          <ErrorState size="inline" message="This conversation did not load" onRetry={onReload} retryLabel="Try again" />
        ) : state === 'working' ? (
          <Working
            time={transcript.time}
            clockAhead={clockAhead}
            step={step}
            slowText={cloud && transcript.status === 'queued' ? CLOUD_LINE : null}
            className={entries.at(-1)?.kind === 'user' ? 'mt-2' : undefined}
          />
        ) : state === 'waiting' ? (
          <StateWord icon={MessageCircleQuestion} live>
            {STATE_LABELS.waiting}
          </StateWord>
        ) : null}
        {subagents ? (
          <SubagentsMarker subagents={subagents} listOnly={state === 'working' && waitingOnBackground(transcript)} className={ENTERS} />
        ) : null}
      </ConversationContent>
      <ConversationScrollButton />
    </Conversation>
  );
}
