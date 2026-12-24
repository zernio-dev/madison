'use client';

import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import type { FileUIPart } from 'ai';
import { ListChecks, Mic, Plus } from '@/components/ui/icons';
import { CalendarClock } from '@/components/ui/icons';
import { Attachment, AttachmentInfo, AttachmentPreview, AttachmentRemove, Attachments } from '@/components/ai-elements/attachments';
import {
  PromptInput,
  PromptInputBody,
  PromptInputButton,
  PromptInputFooter,
  PromptInputHeader,
  PromptInputSubmit,
  PromptInputTools,
  usePromptInputAttachments,
  type PromptInputMessage,
  type PromptInputProps,
} from '@/components/ai-elements/prompt-input';
import { ErrorMark } from '@/components/ui/marks';
import { keepDraft, takeDraft } from '@/libs/auth/signed-out';
import { CatalogMenu } from './CatalogMenu';

/** One line: the full list of what `@` reaches lives in the menu itself and in the routine prompt's help. */
const COMPOSER_PLACEHOLDER = '/ for skills, @ for products, alerts, assets…';
import type { MessageDraft } from './chat-api';
import { CustomTools } from './CustomTools';
import { McpStatus } from './McpStatus';
import { TokenField, typedAfter, type TokenFieldProps } from './TokenField';
import type { McpServer } from './transcript';
import { useCatalogMenu } from './use-catalog-menu';
import { useDictation } from './use-dictation';

const ACCEPTED = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_IMAGES = 5;
// The server refuses more; checked here first so the message is not uploaded only to be turned away.
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;

const REFUSALS: Record<Parameters<NonNullable<PromptInputProps['onError']>>[0]['code'], string> = {
  accept: 'Madison reads images only: PNG, JPEG, GIF or WebP',
  max_files: `A message takes at most ${MAX_IMAGES} images`,
  max_file_size: 'The images of one message can total at most 4 MB',
};

async function toFile(part: FileUIPart): Promise<File> {
  const blob = await (await fetch(part.url)).blob();
  return new File([blob], part.filename ?? 'image', { type: part.mediaType });
}

function tooLarge(images: File[]): string | null {
  const total = images.reduce((sum, image) => sum + image.size, 0);
  return total > MAX_TOTAL_BYTES ? `${REFUSALS.max_file_size}; these come to ${(total / (1024 * 1024)).toFixed(1)} MB` : null;
}

interface DraftImages {
  restore: (images: File[]) => void;
}

function AttachedAssets({ onRemoved, ref }: { onRemoved: () => void; ref: Ref<DraftImages> }) {
  const { files, add, remove } = usePromptInputAttachments();
  useImperativeHandle(ref, () => ({ restore: add }), [add]);
  if (files.length === 0) return null;
  return (
    <PromptInputHeader>
      <Attachments variant="inline" role="group" aria-label="Assets">
        {files.map((file) => (
          <Attachment
            key={file.id}
            data={file}
            onRemove={() => {
              remove(file.id);
              onRemoved();
            }}
          >
            <AttachmentPreview />
            <AttachmentInfo className="max-w-[14rem]" />
            <AttachmentRemove label={`Remove ${file.filename}`} />
          </Attachment>
        ))}
      </Attachments>
    </PromptInputHeader>
  );
}

function AddAssetsButton() {
  const { openFileDialog } = usePromptInputAttachments();
  return (
    <PromptInputButton aria-label="Add assets" onClick={openFileDialog}>
      <Plus className="size-4" />
    </PromptInputButton>
  );
}

/** PromptInput has no field of its own, so its keys live here: Enter sends unless Shift is held, and Backspace in an empty draft takes the last asset off. */
function DraftField({ onKeyDown, ...field }: TokenFieldProps) {
  const attachments = usePromptInputAttachments();
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      const form = event.currentTarget.closest('form');
      if (!form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled) form?.requestSubmit();
    }
    const lastAsset = attachments.files.at(-1);
    if (event.key === 'Backspace' && field.value === '' && lastAsset) {
      event.preventDefault();
      attachments.remove(lastAsset.id);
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
  hasText,
  onInterrupt,
}: {
  busy: boolean;
  sending: boolean;
  hasText: boolean;
  onInterrupt: () => void;
}) {
  const { files } = usePromptInputAttachments();
  const hasDraft = hasText || files.length > 0;
  const stop = (
    <PromptInputSubmit status="streaming" onStop={onInterrupt} aria-label="Interrupt Madison" variant="outline" className="rounded-full" />
  );
  if (busy && !hasDraft) return stop;
  const submit = (
    <PromptInputSubmit
      status={sending && !hasDraft ? 'submitted' : undefined}
      aria-label={busy ? 'Queue message' : 'Send'}
      className="rounded-full"
      disabled={!hasDraft}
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

/** `claude-opus-5-5` reads as `Opus 5.5`; an id of another shape is shown as it is. */
function describeModel(model: string): string {
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(model);
  if (!match) return model;
  const [, family, major, minor] = match;
  return `${family[0].toUpperCase()}${family.slice(1)} ${minor ? `${major}.${minor}` : major}`;
}

export function Composer({
  busy,
  planMode,
  model,
  mcpServers,
  customTools,
  seed = null,
  sendNow = null,
  onSend,
  onPlanMode,
  onInterrupt,
  onFollowUp,
}: {
  /** Madison is working: the interrupt shows, and a message sent now is queued. */
  busy: boolean;
  /** The model answering this conversation, once the service has said. */
  model: string | null;
  mcpServers: McpServer[];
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
  const draftImages = useRef<DraftImages>(null);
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
  const startedOnce = useRef(false);
  useLayoutEffect(() => {
    if (startedOnce.current) return;
    startedOnce.current = true;
    const kept = takeDraft();
    const start = seed?.text ?? kept ?? '';
    if (start) setText((typed) => typedAfter(start, typed));
    if (seed) setSeeded(seed.token);
    setStarted(true);
  }, [seed]);
  // A session that ends while someone types sends the tab to the sign-in page: the text is kept for after it.
  const unsent = useRef('');
  useEffect(() => {
    unsent.current = text;
  }, [text]);
  useEffect(() => {
    const keep = () => keepDraft(unsent.current);
    window.addEventListener('pagehide', keep);
    return () => window.removeEventListener('pagehide', keep);
  }, []);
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
  const submit = async ({ files }: PromptInputMessage) => {
    if (!text.trim() && files.length === 0) throw new Error('Nothing to send');
    const images = await Promise.all(files.map(toFile));
    const refusal = tooLarge(images);
    setAssetError(refusal);
    if (refusal) throw new Error(refusal);
    const message = text.trim();
    setSending(true);
    setText('');
    void onSend({ text: message, images }).then((accepted) => {
      setSending(false);
      if (accepted) return;
      refusedText.current = message;
      setText((current) => (current ? typedAfter(message, current) : message));
      if (images.length > 0) draftImages.current?.restore(images);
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
        <PromptInput
          accept={ACCEPTED.join(',')}
          multiple
          maxFiles={MAX_IMAGES}
          maxFileSize={MAX_TOTAL_BYTES}
          onError={({ code }) => setAssetError(REFUSALS[code])}
          onSubmit={submit}
        >
          <AttachedAssets ref={draftImages} onRemoved={() => setAssetError(null)} />
          <PromptInputBody>
            <DraftField {...catalog.field} value={text} placeholder={COMPOSER_PLACEHOLDER} aria-label="Message Madison" />
          </PromptInputBody>
          <PromptInputFooter>
            <PromptInputTools>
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
                  <ListChecks className="size-4" /> <span className="max-sm:sr-only">Plan</span>
                </PromptInputButton>
              ) : null}
              {onFollowUp ? (
                <PromptInputButton onClick={onFollowUp}>
                  <CalendarClock className="size-4" /> <span className="max-sm:sr-only">Follow up</span>
                </PromptInputButton>
              ) : null}
              <CustomTools tools={customTools} />
              {model ? (
                <span className="whitespace-nowrap px-2 text-xs text-muted-foreground max-sm:hidden" title={model}>
                  {describeModel(model)}
                </span>
              ) : null}
              <McpStatus servers={mcpServers} />
            </PromptInputTools>
            <PromptInputTools>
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
              <SendOrInterrupt busy={busy} sending={sending} hasText={text.trim().length > 0} onInterrupt={onInterrupt} />
            </PromptInputTools>
          </PromptInputFooter>
        </PromptInput>
      </CatalogMenu>
    </div>
  );
}
