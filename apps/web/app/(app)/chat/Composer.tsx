'use client';

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { CHAT_FILE_TYPES, CHAT_IMAGES_MAX_TOTAL_BYTES, isVideoType } from '@madison/chat-tools';
import { ListChecks, Mic, Plus } from '@/components/ui/icons';
import { CalendarClock } from '@/components/ui/icons';
import {
  PromptInput,
  PromptInputBody,
  PromptInputButton,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTools,
  usePromptInputAttachments,
} from '@/components/ai-elements/prompt-input';
import { ErrorMark } from '@/components/ui/marks';
import { keepDraft, takeDraft } from '@/libs/auth/signed-out';
import { useViewerId } from '@/libs/auth/viewer';
import { CatalogMenu } from './CatalogMenu';

/** One line: the full list of what `@` reaches lives in the menu itself and in the routine prompt's help. */
const COMPOSER_PLACEHOLDER = '/ for skills, @ for products, alerts, assets…';
import { AttachedFiles } from './AttachedFiles';
import type { MessageDraft } from './chat-api';
import { CustomTools } from './CustomTools';
import { DraftFiles, mustWait } from './draft-files';
import { picturesToKeep } from './file-copies';
import { McpButton } from './McpButton';
import { McpStatus } from './McpStatus';
import { ModelButton, type ModelButtonProps } from './ModelButton';
import { TokenField, typedAfter, type TokenFieldProps } from './TokenField';
import type { McpServer } from './transcript';
import { useCatalogMenu } from './use-catalog-menu';
import { useDictation } from './use-dictation';

/** The ends of the names too: not each browser knows the type of a MOV file. */
const ACCEPTED = [...Object.keys(CHAT_FILE_TYPES), '.mp4', '.mov'].join(',');
const TOO_LARGE = 'These pictures are too large to send together. Remove some of them.';
const NO_FILES: ReturnType<DraftFiles['read']> = [];

function AddAssetsButton() {
  const { openFileDialog } = usePromptInputAttachments();
  return (
    <PromptInputButton aria-label="Add assets" onClick={openFileDialog}>
      <Plus className="size-4" />
    </PromptInputButton>
  );
}

/** PromptInput has no field of its own, so its keys live here: Enter sends unless Shift is held, and Backspace in an empty draft takes the last asset off. */
function DraftField({ onKeyDown, onRemoveLast, ...field }: TokenFieldProps & { onRemoveLast: (() => void) | null }) {
  const attachments = usePromptInputAttachments();
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      const form = event.currentTarget.closest('form');
      if (!form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled) form?.requestSubmit();
    }
    if (event.key === 'Backspace' && field.value === '' && onRemoveLast) {
      event.preventDefault();
      onRemoveLast();
    }
  };
  return (
    <TokenField
      {...field}
      onKeyDown={handleKeyDown}
      onPasteFiles={attachments.add}
      className="max-h-48 min-h-10 w-full flex-1 overflow-y-auto px-3 py-3"
    />
  );
}

/** While Madison works the stop button stays, and a draft can still be sent: it waits in the queue for the answer to end. */
function SendOrInterrupt({
  busy,
  sending,
  hasDraft,
  waits,
  preparing,
  onInterrupt,
}: {
  busy: boolean;
  sending: boolean;
  hasDraft: boolean;
  /** A file is not at Zernio yet. */
  waits: boolean;
  /** Its pictures get smaller. */
  preparing: boolean;
  onInterrupt: () => void;
}) {
  const stop = (
    <PromptInputSubmit status="streaming" onStop={onInterrupt} aria-label="Interrupt Madison" variant="outline" className="rounded-full" />
  );
  if (busy && !hasDraft) return stop;
  const submit = (
    <PromptInputSubmit
      status={preparing || (sending && !hasDraft) ? 'submitted' : undefined}
      aria-label={busy ? 'Queue message' : 'Send'}
      className="rounded-full"
      disabled={!hasDraft || waits || preparing}
    />
  );
  if (!busy) return submit;
  return (
    <>
      {stop}
      {submit}
    </>
  );
}

export function Composer({
  chatId = null,
  createdChat = null,
  busy,
  planMode,
  model,
  mcpServers,
  onShowMcp,
  customTools,
  seed = null,
  sendNow = null,
  onSend,
  onPlanMode,
  onInterrupt,
  onFollowUp,
}: {
  /** The chat that is open; null for a new one. */
  chatId?: string | null;
  /** The last chat that a first message from this box created: the new chat that was open until then. */
  createdChat?: string | null;
  /** Madison is working: the interrupt shows, and a message sent now is queued. */
  busy: boolean;
  /** The model button: what this chat, or a new one, runs on. */
  model: ModelButtonProps;
  /** The servers of the open chat, as its process has them. */
  mcpServers: McpServer[];
  /** Opens the side panel of an MCP server, or of a new one. Absent where a person cannot connect their own. */
  onShowMcp?: (id: string) => void;
  /** Madison's own tools, by their own names. */
  customTools: string[];
  planMode: boolean;
  /** Text to start the draft from. Each `token` replaces the draft once, so what is typed after it survives every later render. */
  seed?: { token: string; text: string } | null;
  /** Each new value sends what is in the box once, as a press on Send. */
  sendNow?: string | null;
  /** Resolves true when the message was accepted or queued, which clears the draft. */
  onSend: (draft: MessageDraft) => Promise<boolean>;
  /** Absent where there is no plan mode. */
  onPlanMode?: (on: boolean) => void;
  onInterrupt: () => void;
  /** Absent until there is a chat to follow up on. */
  onFollowUp?: () => void;
}) {
  const [text, setText] = useState('');
  const [assetError, setAssetError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [draftFiles] = useState(() => new DraftFiles());
  const files = useSyncExternalStore(draftFiles.subscribe, draftFiles.read, () => NO_FILES);
  useEffect(() => () => draftFiles.stop(), [draftFiles]);
  const dictation = useDictation((phrase) => setText((current) => (current ? `${current} ${phrase}` : phrase)));
  const catalog = useCatalogMenu({ value: text, onValueChange: setText });
  const [seeded, setSeeded] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  if (started && seed && seed.token !== seeded) {
    setSeeded(seed.token);
    setText(seed.text);
  }
  // What the draft starts with lives in this tab's storage: the server draws an empty box, so the first render does too, and
  // the text comes right after it. A session that ended while someone typed left its text for after the sign-in. What was typed
  // before the page was ready (TokenField has just taken it over) goes after either.
  const viewerId = useViewerId();
  const startedOnce = useRef(false);
  useLayoutEffect(() => {
    if (startedOnce.current) return;
    startedOnce.current = true;
    const kept = takeDraft(viewerId);
    const start = seed?.text ?? kept ?? '';
    if (start) setText((typed) => typedAfter(start, typed));
    if (seed) setSeeded(seed.token);
    setStarted(true);
  }, [seed, viewerId]);
  // A session that ends while someone types sends the tab to the sign-in page: the text is kept for after it.
  const unsent = useRef('');
  useEffect(() => {
    unsent.current = text;
  }, [text]);
  useEffect(() => {
    const keep = () => keepDraft(unsent.current, viewerId);
    window.addEventListener('pagehide', keep);
    return () => window.removeEventListener('pagehide', keep);
  }, [viewerId]);
  const { fieldRef } = catalog.menu;
  useEffect(() => {
    const field = fieldRef.current;
    if (!seeded || !field) return;
    field.focus();
    field.setCaret(Number.POSITIVE_INFINITY);
  }, [seeded, fieldRef]);

  /**
   * PromptInput keeps the draft when this throws and clears it when this resolves, so it resolves before the send
   * finishes: the message leaves the box on the click, and a send that fails puts it back, before what was typed since.
   */
  const refusedText = useRef<string | null>(null);
  const makingRoom = useRef(false);
  const [preparing, setPreparing] = useState(false);
  /** The page as it is now: getting pictures smaller takes a while, and the first message of a new chat can create it meanwhile. */
  const now = useRef({ chatId, createdChat, onSend });
  useEffect(() => {
    now.current = { chatId, createdChat, onSend };
  });
  const submit = async () => {
    if (makingRoom.current || (!text.trim() && files.length === 0) || mustWait(files)) throw new Error('Nothing to send');
    const stills = files.flatMap(({ still }) => still ?? []);
    const pictures = files.filter(({ type }) => !isVideoType(type)).map(({ file }) => file);
    // Large pictures get smaller first. Until then the message stays in the box: in the thread and the queue nobody would see it.
    makingRoom.current = true;
    setPreparing(true);
    const images = await picturesToKeep(
      pictures,
      CHAT_IMAGES_MAX_TOTAL_BYTES - stills.reduce((total, { size }) => total + size, 0),
    ).finally(() => {
      makingRoom.current = false;
      setPreparing(false);
    });
    setAssetError(images ? null : TOO_LARGE);
    const open = now.current;
    const gotItsId = chatId === null && open.createdChat !== createdChat && open.chatId === open.createdChat;
    // With another chat open or other files by now, the person presses Send again.
    if (!images || (open.chatId !== chatId && !gotItsId) || draftFiles.read() !== files) return;
    const message = unsent.current.trim();
    setSending(true);
    setText('');
    draftFiles.take(files);
    void open.onSend({ text: message, images, ...(files.length > 0 ? { files, stills } : {}) }).then((accepted) => {
      setSending(false);
      if (accepted) return;
      refusedText.current = message;
      setText((current) => (current ? typedAfter(message, current) : message));
      draftFiles.restore(files);
    });
  };

  const box = useRef<HTMLDivElement>(null);
  const sentFor = useRef(sendNow);
  useEffect(() => {
    if (sendNow === sentFor.current) return;
    sentFor.current = sendNow;
    // Only the message that was refused goes by itself. With words that were typed after it, the person sends it.
    if (unsent.current.trim() !== refusedText.current) return;
    box.current?.querySelector('form')?.requestSubmit();
  }, [sendNow]);

  return (
    <div ref={box} className="space-y-1.5">
      {assetError ? (
        <p role="alert" className="px-2 text-xs text-foreground">
          <ErrorMark />
          {assetError}
        </p>
      ) : null}
      <CatalogMenu menu={catalog.menu}>
        <PromptInput accept={ACCEPTED} multiple onFiles={(added) => setAssetError(draftFiles.add(added))} onSubmit={submit}>
          <AttachedFiles
            files={files}
            onRemove={(id) => {
              draftFiles.remove(id);
              setAssetError(null);
            }}
            onRetry={(id) => draftFiles.retry(id)}
          />
          <PromptInputBody>
            <DraftField
              {...catalog.field}
              value={text}
              placeholder={COMPOSER_PLACEHOLDER}
              aria-label="Message Madison"
              onRemoveLast={files.length > 0 ? () => draftFiles.remove(files.at(-1)!.id) : null}
            />
          </PromptInputBody>
          {/* The row looks at its own width, not at the window's: a column beside it makes it narrow too. `max-[40rem]`: icons with no words.
              A part more than fits goes to a second line, and never under the send button: on a phone, the model and the MCP servers. */}
          <PromptInputFooter className="@container">
            <PromptInputTools className="flex-wrap">
              <AddAssetsButton />
              {onPlanMode ? (
                <PromptInputButton
                  aria-pressed={planMode}
                  onClick={() => onPlanMode(!planMode)}
                  className={
                    planMode
                      ? 'bg-brand-subtle text-brand-text hover:bg-brand-subtle hover:text-brand-text look-v2:hover:bg-brand-subtle'
                      : undefined
                  }
                >
                  <ListChecks className="size-4" /> <span className="@max-[40rem]:sr-only">Plan</span>
                </PromptInputButton>
              ) : null}
              {onFollowUp ? (
                <PromptInputButton onClick={onFollowUp}>
                  <CalendarClock className="size-4" /> <span className="@max-[40rem]:sr-only">Follow up</span>
                </PromptInputButton>
              ) : null}
              <CustomTools tools={customTools} />
              <ModelButton {...model} />
              {onShowMcp ? <McpButton session={mcpServers} onShow={onShowMcp} /> : <McpStatus servers={mcpServers} />}
            </PromptInputTools>
            <PromptInputTools className="shrink-0">
              {dictation.supported ? (
                <PromptInputButton
                  aria-pressed={dictation.listening}
                  aria-label={dictation.listening ? 'Stop dictating' : 'Dictate'}
                  onClick={dictation.toggle}
                  className={
                    dictation.listening
                      ? 'bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground look-v2:hover:bg-primary'
                      : undefined
                  }
                >
                  <Mic className="size-4" />
                </PromptInputButton>
              ) : null}
              <SendOrInterrupt
                busy={busy}
                sending={sending}
                hasDraft={text.trim().length > 0 || files.length > 0}
                waits={mustWait(files)}
                preparing={preparing}
                onInterrupt={onInterrupt}
              />
            </PromptInputTools>
          </PromptInputFooter>
        </PromptInput>
      </CatalogMenu>
    </div>
  );
}
