'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { newDatabaseId } from '@madison/core/api/database-id';
import type { StagedConflict } from '@madison/core/madison/brain/store/chat-staged';
import type { ChatResolution, ChatRoutine, ChatRoutineDates, ChatSession } from '@madison/core/madison';
import { CLOUD_PROVIDER_KEYS } from '@madison/core/madison/setup/cloud-keys-contract';
import { MODEL_NEEDED, modelNeededOf } from '@madison/core/madison/setup/model-needed';
import type { ChatModelChoice } from '@madison/core/madison/providers/chat-models';
import { isOwnerId } from '@madison/core/madison/owner-identity';
import { AskForAccess, useAccess } from '../access';
import { ClaudeLoginCard } from '../claude-login/ClaudeLoginCard';
import { type OnSignedIn, useClaudeLogin } from '../claude-login/claude-login-api';
import { NoModelGiven, useModelNeed } from '../model-provider/model-need';
import { ConnectProvider } from '../model-provider/ConnectProvider';
import { ModelLine } from '../model-provider/ModelLine';
import { CLOUD_KEYS_KEY, saveCloudModel, useCloudKeys } from '../settings/cloud-keys-api';
import { ErrorBanner } from '../paged-list';
import {
  ChatApiError,
  createSession,
  changedAgain,
  conflictOf,
  decideStaged,
  deleteSession,
  interruptTurn,
  respondToRequest,
  rewindToMessage,
  runRoutine as startRoutineRun,
  sendMessage,
  setMode,
  type MessageDraft,
} from './chat-api';
import { type ChatFix, ChatThread, type MessageEdit, type OutgoingMessage } from './ChatThread';
import { Composer } from './Composer';
import { ConversationSidebar } from './ConversationSidebar';
import { ChatContextBar } from './FollowUps';
import { chatState } from './chat-state';
import { attentionOf } from './conversation-attention';
import { McpDrawer } from './McpButton';
import { ReportDrawer, ReportsProvider, reportViewOf } from './ReportArtifact';
import { writeConversationId } from './conversation-url';
import { StagedChangesBar, StagedChangesSidebar } from './StagedChangesSidebar';
import {
  adoptQueued,
  type Hold,
  holdOf,
  putBeforeWaiting,
  queuedIn,
  type QueuedMessage,
  requeue,
  type SecondTry,
  turnOpen,
  withHold,
  withoutTry,
  withTry,
} from './message-queue';
import { QueuedMessages } from './QueuedMessages';
import { forgetSent, rememberSent, sentAgain } from './sent-images';
import { filesOfDraft } from './sent-files';
import {
  didNothingAfter,
  failedMessage,
  isBusy,
  loginFailure,
  type ModelFix,
  openChatState,
  openFix,
  saidNothingAfter,
  type StagedFile,
  waitingPlan,
} from './transcript';
import { useChatSession } from './use-chat-session';
import { useChatModels } from './use-chat-models';
import { useConversations } from './use-conversations';
import { useLiveLists } from './live-lists';
import { SETUP_KEY, useSetup } from '../setup/use-setup';
import { Button } from '@/components/ui/button';
import { ArrowLeft } from '@/components/ui/icons';
import { useLasting } from '@/hooks/use-lasting';
import { usePanelWidths } from './use-panel-widths';
import { useRoutines } from './use-routines';
import { useSeen } from './use-seen';

type Mode = ChatSession['permissionMode'];

/** The stream is cut and resumed routinely (the platform caps how long it stays open); only a reconnect that drags on is worth a word. */
const RECONNECT_NOTICE_MS = 4000;
/** A queued message that met another chat's turn is tried again after this. */
const CONFLICT_RETRY_MS = 5000;

const modelChanged = (name: string) => `The model of this workspace is now ${name}. Change it in Settings.`;

/**
 * A conversation started in plan mode is shown only once the service has it in plan mode; when that fails it is
 * deleted again, so a retry cannot run the first message in the default mode.
 */
async function startConversation({
  planFirst,
  title,
  choice,
}: {
  planFirst: boolean;
  title?: string;
  choice?: ChatModelChoice;
}): Promise<ChatSession> {
  const session = await createSession({ title, choice });
  if (!planFirst) return session;
  try {
    await setMode({ sessionId: session.id, permissionMode: 'plan' });
    return { ...session, permissionMode: 'plan' };
  } catch (error) {
    await deleteSession(session.id).catch(() => {});
    throw error;
  }
}

/** `ask` is what "Ask Madison" sent over: it opens an empty conversation with its text in the composer, once, and the conversation that draft starts takes its title. */
export function MadisonChat({
  userId,
  userEmail,
  ask = null,
  onAskStarted,
  cloud = false,
  ofSetup = false,
  ownMcp = false,
}: {
  userId: string;
  /** Who looks at the page, as their messages name them. */
  userEmail: string;
  ask?: { token: string; title: string; text: string } | null;
  onAskStarted?: () => void;
  cloud?: boolean;
  /** The conversation that builds the brain, before the set-up is finished: no other one, and the way back to the set-up. */
  ofSetup?: boolean;
  /** A person can connect their own MCP servers here (MADISON_CUSTOM_MCP). */
  ownMcp?: boolean;
}) {
  const queryClient = useQueryClient();
  const { canChat, isOwner } = useAccess();
  // Only the owner may change the servers, as in Settings: everyone else sees their state (McpStatus).
  const changesMcp = ownMcp && isOwner && !ofSetup;
  const chat = useConversations();
  const routines = useRoutines();
  const { layoutRef, ...panelWidths } = usePanelWidths();
  const sessionId = chat.activeId;
  const {
    transcript,
    liveSince,
    connection,
    clockAhead,
    error: loadError,
    assumeMode,
    reload,
  } = useChatSession(sessionId, useLiveLists(chat.listed));
  /** The mode picked before any conversation exists; it is applied to the one the first message starts. */
  const [planFirst, setPlanFirst] = useState(false);
  const [addingFollowUp, setAddingFollowUp] = useState(false);
  const { needModel, withModel, dropNeed } = useModelNeed();
  const [modelsOpen, setModelsOpen] = useState(false);
  const [connecting, setConnecting] = useState(false);
  /** The MCP server in the side panel by its id, or 'new'. */
  const [mcpShown, setMcpShown] = useState<string | null>(null);
  const models = useChatModels(sessionId, { changedAt: transcript.modelChangedAt, connecting });
  const closeConnect = useCallback(() => setConnecting(false), []);
  /** Changed once a model came for a message that waits in the box: the composer then sends it. */
  const [sendNow, setSendNow] = useState<string | null>(null);
  /** The last refusal of a message for want of a model, until a model came: in its chat, the line over the box opens the panel again. */
  const [modelAsk, setModelAsk] = useState<{ sessionId: string | null; error: Error; onReady: () => void } | null>(null);
  /** The chats whose message was refused for want of a model: the queue of each waits until it went out, or the person presses Send again. */
  const [holds, setHolds] = useState<Hold[]>([]);
  const hold = holdOf(holds, sessionId);
  const setHold = (inBox: boolean | null) => setHolds((current) => withHold(current, sessionId, inBox));
  /** The last chat that a first message created here. The ref has it before the page shows that chat. */
  const [createdChat, setCreatedChat] = useState<string | null>(null);
  const justCreated = useRef<string | null>(null);
  const openChat = useRef(sessionId);
  // Another chat opened: a model that comes now sends nothing by itself.
  useEffect(() => {
    openChat.current = sessionId;
    return dropNeed;
  }, [sessionId, dropNeed]);
  /** That conversation reads as planned until its first event, `mode.changed`, arrives on the stream. */
  const [startedInPlan, setStartedInPlan] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  /** The title an Ask Madison gave the conversation its draft will start. Any conversation that opens before the draft is sent drops it. */
  const [askTitle, setAskTitle] = useState<string | null>(null);
  /** "Ask Madison to change this" on a staged ad change: its request goes in the composer, to finish and send. */
  const [changeAsk, setChangeAsk] = useState<{ token: string; text: string } | null>(null);
  // A new Ask Madison from elsewhere comes after it, so it wins.
  const [askToken, setAskToken] = useState(ask?.token ?? null);
  if ((ask?.token ?? null) !== askToken) {
    setAskToken(ask?.token ?? null);
    setChangeAsk(null);
  }
  if (askTitle !== null && sessionId !== null) setAskTitle(null);
  /** Shown from the click until the stream delivers the message, so the thread answers the send at once. */
  const [outgoing, setOutgoing] = useState<(OutgoingMessage & { sessionId: string | null }) | null>(null);
  /** Messages typed while Madison answers, in the order typed; each conversation's go out one by one when its turn ends. */
  const [queue, setQueue] = useState<QueuedMessage[]>([]);
  /** A queued message is on its way: the next waits for its turn, not only for its request. */
  const draining = useRef(false);
  /**
   * The queued message the service last refused; it waits at the front. A 409 (the turn had not quite ended) is tried
   * again once a new event arrives, or after a while (in the cloud another chat's turn can hold it); any other refusal shows its error and waits for Send again or Remove.
   */
  const [refused, setRefused] = useState<{ id: string; atSeq: number | null } | null>(null);
  const [tries, setTries] = useState<SecondTry[]>([]);
  /** The chat whose card changed the model of the workspace, and its last entry then. */
  const [modelChange, setModelChange] = useState<{ sessionId: string; after: number; name: string } | null>(null);
  const changingModel = useRef(false);
  const secondTry = tries.find((one) => one.sessionId === sessionId) ?? null;
  const sendsAgain = secondTry?.going === true;
  // They are only in this page: the browser asks before it closes or reloads it.
  const holdsMessages = queue.length > 0 || tries.length > 0;
  useEffect(() => {
    if (!holdsMessages) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [holdsMessages]);
  const fail = (error: Error) => setActionError(error.message);
  /** A linked conversation that cannot be loaded stays shown with its error, but a reload opens the empty chat instead: until it loads after all. */
  useEffect(() => {
    if (connection === 'failed') writeConversationId(null);
    else if (connection === 'live') writeConversationId(sessionId);
  }, [connection, sessionId]);

  const respond = useMutation({ mutationFn: respondToRequest, onError: fail });
  const interrupt = useMutation({ mutationFn: interruptTurn, onError: fail });
  /** Why the last Publish or Discard was refused: shown next to Publish, until the next decision or message. */
  const [decisionError, setDecisionError] = useState<{
    sessionId: string;
    message: string;
    /** The files that changed in the brain meanwhile, for the staged set `of`; `again`: after the person chose to publish over them. */
    conflict: StagedConflict | null;
    of: StagedFile[] | null;
    again: boolean;
  } | null>(null);
  /** The staged set on screen at the last decision: a comparison is of that set, and goes once a turn stages another. */
  const decidedOn = useRef<StagedFile[] | null>(null);
  const decide = useMutation({
    mutationFn: decideStaged,
    // Offline it fails at once: a paused one would wait with no end, then publish by itself.
    networkMode: 'always',
    onError: (error, { sessionId: decided, over }) =>
      setDecisionError({
        sessionId: decided,
        message: error.message,
        conflict: conflictOf(error),
        of: decidedOn.current,
        again: changedAgain(conflictOf(error), over),
      }),
  });
  const mode = useMutation({
    mutationFn: setMode,
    onSuccess: (_result, { permissionMode }) => assumeMode(permissionMode),
    onError: fail,
  });

  const delivered = outgoing !== null && transcript.items.some((item) => item.kind === 'user' && item.messageId === outgoing.messageId);
  // Once on the stream it is no longer on its way. Dropped here, so a later edit that cuts it (in any tab) cannot bring it back.
  if (delivered) setOutgoing(null);
  /** Goes to the open conversation, or starts one; resolves with the refusal, if any. A queued message keeps the id it was queued under. */
  const deliver = async (draft: MessageDraft, messageId: string = newDatabaseId()): Promise<Error | null> => {
    setActionError(null);
    setDecisionError(null);
    // The id is minted before the request so the sender's previews are filed under it before its event can arrive on the stream.
    rememberSent(messageId, draft);
    const images = draft.images.map((image) => ({ mediaType: image.type, bytes: image.size }));
    setOutgoing({ sessionId, messageId, text: draft.text, images, ...filesOfDraft(draft), planMode });
    try {
      let target = sessionId;
      if (!target) {
        chat.draft();
        const choice = await models.forNewChat();
        const created = await startConversation({ planFirst: planMode, title: askTitle ?? undefined, choice });
        target = created.id;
        models.adopt(created.id);
        if (planMode) setStartedInPlan(created.id);
        setPlanFirst(false);
        setOutgoing((current) => (current?.messageId === messageId ? { ...current, sessionId: created.id } : current));
        setQueue((current) => adoptQueued(current, created.id));
        justCreated.current = created.id;
        setCreatedChat(created.id);
        chat.adopt(created);
      }
      await models.settled();
      await sendMessage({ sessionId: target, messageId, draft });
      setModelAsk((current) => (current?.sessionId === sessionId ? null : current));
      void chat.refresh();
      return null;
    } catch (error) {
      forgetSent(messageId);
      setOutgoing(null);
      // A new chat that is refused can be so for its model: the button then shows what is there now.
      if (!sessionId) void models.refresh();
      return error as Error;
    }
  };
  /** Whether the refusal opened the panel of the model; `onReady` runs once a model came, while the same chat is still open. */
  const asksModel = (error: Error, onReady: () => void) => {
    const came = () => {
      setModelAsk(null);
      void models.refresh();
      if (openChat.current === sessionId) onReady();
    };
    if (openChat.current !== sessionId || !needModel(error, { onReady: came })) return false;
    setModelAsk({ sessionId, error, onReady: came });
    // The line goes when these say that a model or its key is there, so they have to be of now.
    for (const queryKey of [SETUP_KEY, CLOUD_KEYS_KEY]) void queryClient.invalidateQueries({ queryKey });
    return true;
  };
  const send = async (draft: MessageDraft, { fromBox = false } = {}): Promise<boolean> => {
    if (hold && fromBox) setHold(false);
    const error = await deliver(draft);
    // Refused for want of a model: the message goes back in the box, and out from there once a model came, before the ones that wait.
    const asks = error !== null && fromBox && asksModel(error, () => setSendNow(newDatabaseId()));
    // Back in the box for any other reason, it is still the one that the others wait for.
    if (fromBox) setHold(asks || (error !== null && hold !== null) ? true : null);
    if (error && !asks) fail(error);
    return error === null;
  };

  /** The model of this chat from its next message on. One of another provider starts a new chat: this one keeps its provider. */
  const chooseModel = (choice: ChatModelChoice) => {
    setActionError(null);
    const startsNew = sessionId !== null && choice.provider !== models.menu?.current?.provider;
    void models.choose(choice, { forNewChat: startsNew }).catch(fail);
    if (startsNew) chat.draft();
  };
  const pendingMode: Mode | null = mode.isPending ? mode.variables.permissionMode : null;
  const awaitingPlanEvent = sessionId !== null && sessionId === startedInPlan && transcript.lastSeq === 0;
  const planMode = sessionId ? (pendingMode ?? (awaitingPlanEvent ? 'plan' : transcript.permissionMode)) === 'plan' : planFirst;
  const changePlanMode = (on: boolean) => {
    setActionError(null);
    if (sessionId) mode.mutate({ sessionId, permissionMode: on ? 'plan' : 'default' });
    else setPlanFirst(on);
  };
  /** The server opens the chat and sends the routine's message, so a run started here reads like a scheduled one. */
  const runRoutine = async (routine: ChatRoutine, dates?: ChatRoutineDates) => {
    setActionError(null);
    try {
      chat.adopt(await withModel(() => startRoutineRun({ routineId: routine.id, dates })));
      void routines.refresh();
    } catch (error) {
      if (!(error instanceof NoModelGiven)) fail(error as Error);
      throw error;
    }
  };
  const startedAsk = useRef<string | null>(null);
  useEffect(() => {
    if (!canChat || !ask || startedAsk.current === ask.token) return;
    startedAsk.current = ask.token;
    onAskStarted?.();
    setActionError(null);
    chat.draft();
    setAskTitle(ask.title);
  });
  const seen = useSeen({ userId, listed: chat.listed, openId: sessionId, openSeq: transcript.lastSeq });
  const pending = outgoing && outgoing.sessionId === sessionId && !delivered ? outgoing : null;
  /** The thread and the row of this chat show this one value. A chat that cannot be read any more does not work for this page. */
  const state = connection === 'failed' && !pending ? null : openChatState({ transcript, sending: pending !== null, liveSince });
  // The open conversation reports its state live; the list only learns of it at the next poll.
  const conversations = chat.conversations.map((conversation) => {
    const open = conversation.id === sessionId;
    const live = open && ((connection !== 'loading' && connection !== 'failed') || pending !== null);
    return {
      ...conversation,
      ...attentionOf({
        state: live ? state : chatState(conversation),
        lastSeq: conversation.lastSeq,
        seenSeq: seen.seen[conversation.id],
        open,
        marked: seen.isMarked(conversation.id),
        adTrouble: conversation.adTrouble,
      }),
    };
  });
  const openRoutineName = chat.conversations.find((conversation) => conversation.id === sessionId)?.routineName ?? null;
  const error = actionError ?? loadError ?? chat.error ?? routines.error;
  const reconnectingAWhile = useLasting(connection === 'reconnecting', RECONNECT_NOTICE_MS);
  const waiting = queuedIn(queue, sessionId);
  const failedLogin = sessionId ? loginFailure(transcript) : null;
  const failedTurn = sessionId ? failedMessage(transcript, { hosted: cloud, now: Date.now() - clockAhead }) : null;
  // Only an owner of a hosted workspace changes its key and its model.
  const toFix = sessionId ? (openFix(transcript)?.fix ?? null) : null;
  const hasError = sessionId !== null && transcript.items.some(({ kind }) => kind === 'error');
  const { data: keys } = useCloudKeys({ enabled: cloud && (hasError || modelAsk !== null) });
  const owner = !cloud || keys?.canChange === true;
  // During the set-up only another provider helps then, and this chat keeps its own: the step of the set-up starts a new one.
  const needsOtherChat = ofSetup && toFix?.what === 'model';
  /**
   * Madison is answering, a message is on its way, or others wait already: a new message joins the queue. After a login
   * failure, or with no model, the queue stands still, so a message that someone sends then goes out at once. A new chat starts with its
   * first message, so nothing waits behind the ones that are for after it.
   */
  const mustQueue =
    pending !== null ||
    sendsAgain ||
    (waiting.length > 0 && sessionId !== null && !failedLogin && (!hold || waiting.some(({ replaces }) => replaces))) ||
    (sessionId !== null && (connection !== 'live' || turnOpen({ transcript, liveSince })));
  const submit = async (draft: MessageDraft): Promise<boolean> => {
    if (!mustQueue) return send(draft, { fromBox: true });
    // The first message can have created the chat since the last render: what waited moved there, and so does this one.
    const createdSince = justCreated.current === createdChat ? null : justCreated.current;
    const message = { id: newDatabaseId(), sessionId: sessionId ?? createdSince, draft };
    // What the box holds while the queue stands still is the refused message, typed before the ones that wait. While it is on its way
    // once more, the box has a newer one.
    if (!hold?.inBox) {
      setQueue((current) => [...current, message]);
      return true;
    }
    setQueue((current) => putBeforeWaiting(current, message));
    setHold(null);
    return true;
  };
  /**
   * Editing a sent message: the chat goes back to just before it, then the new text goes out first in the queue, so a
   * send that is refused stays there with Send again. When the chat cannot go back, nothing is removed and the editor stays.
   */
  const edit: MessageEdit = {
    allowed: sessionId !== null && !mustQueue,
    save: async (messageId, text) => {
      if (!sessionId) return false;
      setActionError(null);
      let held = false;
      try {
        await withModel(() => rewindToMessage({ sessionId, messageId }));
      } catch (error) {
        // Its second try took the chat back meanwhile, and the editor goes with the message: the new text waits for the person.
        held = secondTry?.messageId === messageId && secondTry.unsure && (error as { status?: unknown }).status === 404;
        if (!held) {
          if (!(error instanceof NoModelGiven)) fail(error as Error);
          return false;
        }
      }
      // The new text takes the place of all that came after, also of a failed message whose second try had no answer.
      setTries((current) => withoutTry(current, sessionId));
      setQueue((current) => [
        { id: newDatabaseId(), sessionId, draft: { text, images: [] }, replaces: true, ...(held ? { held: true as const } : {}) },
        ...current.filter((message) => !(message.held && message.sessionId === sessionId)),
      ]);
      return true;
    },
  };
  const claudeLogin = useClaudeLogin().data;
  // With no model yet nothing is broken: the first message asks for one.
  const { data: setup, isPending: setupLoads } = useSetup();
  // A chat that keeps its provider needs the key of that one; any other chat needs a model.
  const oneProvider = modelAsk && modelNeededOf((modelAsk.error as { details?: unknown }).details)?.provider;
  const hasModel = oneProvider ? keys?.keys[CLOUD_PROVIDER_KEYS[oneProvider]].state === 'set' : setup !== undefined && !setup.modelNone;
  const asksForModel = modelAsk?.sessionId === sessionId && !hasModel;
  /** The failed message as of the last render: the check takes a while, and the chat can move on meanwhile. */
  const openFailure = useRef<string | null>(null);
  const resentByItself = useRef<string | null>(null);
  useEffect(() => {
    openFailure.current = (failedLogin ?? failedTurn)?.message?.messageId ?? null;
  });
  /**
   * The Claude login works again: the chat goes back to before the message that failed, and the message goes out once
   * more, ahead of what was typed since. When the chat cannot go back, the message is sent as a new one. Nothing is sent when
   * another chat is open by now, or when another tab or person sent the message again first. By itself the page sends one text
   * once: when Claude refuses it again after a check that worked, the card has Send again, and nothing goes round in a circle. It sends
   * only a message of the person who looks: a message goes out in the name of who sends it. For another person's, the card has Send again.
   */
  const resendAfterLogin: OnSignedIn = async ({ auto }) => {
    const failed = failedLogin?.message;
    if (!sessionId || !failed) return;
    // An install with one owner has nobody else, whatever name an old message has.
    const isOwn = isOwnerId(userEmail) || failed.userEmail?.trim().toLowerCase() === userEmail.trim().toLowerCase();
    if (auto && !isOwn) return;
    const once = `${sessionId}:${failed.text}`;
    // What a call did before the login failed would be done twice: then only the person sends the message again.
    if (auto && (resentByItself.current === once || !didNothingAfter(transcript.items, failed))) return;
    if (auto) resentByItself.current = once;
    await sendOnceMore(failed, { auto, afterWork: !auto, before: 'Claude works again. ' });
  };
  /** A message that the service refused goes back to the front of the queue. */
  const keepRefused = (message: QueuedMessage, error: Error, atSeq: number) => {
    setQueue((current) => requeue(current, message));
    if (asksModel(error, () => setRefused(null))) return setRefused({ id: message.id, atSeq: null });
    const conflict = error instanceof ChatApiError && error.status === 409 && !modelNeededOf(error.details);
    setRefused({ id: message.id, atSeq: conflict ? atSeq : null });
    if (!conflict) return fail(error);
    setTimeout(() => setRefused((current) => (current?.id === message.id ? null : current)), CONFLICT_RETRY_MS);
  };
  /**
   * The press on the card of a used-up model: the whole workspace changes to the other one, or this chat alone when it has a model of its own. The message goes out once more when Madison
   * neither did nor said anything for it.
   */
  const changeModel = async ({ model, id, name }: NonNullable<ModelFix['otherModel']>) => {
    if (!sessionId || changingModel.current) return;
    changingModel.current = true;
    const failed = failedTurn && !mustQueue && saidNothingAfter(transcript.items, failedTurn.message) ? failedTurn.message : null;
    setActionError(null);
    try {
      if (ownModel) await models.choose({ provider: 'gemini', model: id });
      else {
        queryClient.setQueryData(CLOUD_KEYS_KEY, await saveCloudModel({ provider: 'gemini', model }));
        setModelChange({ sessionId, after: transcript.lastSeq, name });
        void models.refresh();
      }
      if (failed) await sendOnceMore(failed);
    } catch (error) {
      // With no answer the choice can still be saved: the page looks again.
      void queryClient.invalidateQueries({ queryKey: CLOUD_KEYS_KEY });
      fail(error as Error);
    } finally {
      changingModel.current = false;
    }
  };
  /** The model that a person chose for this chat, if any: Settings does not change it, and each person can. */
  const ownModel = sessionId !== null && models.menu?.chosen ? models.menu.current : null;
  const fixFor = ({ what, provider, otherModel, page }: ModelFix): ChatFix | null => {
    if (what === 'page') return page ? { ...page, opensTab: true } : null;
    if (ownModel && what === 'model' && !ofSetup) {
      if (!cloud || !otherModel || ownModel.provider !== 'gemini') return { label: 'Change model', onOpen: () => setModelsOpen(true) };
      return mustQueue || ownModel.model === otherModel.id
        ? null
        : { label: `Switch to ${otherModel.name}`, onPress: () => changeModel(otherModel) };
    }
    // Not when the workspace runs on another provider meanwhile. When it has this model already, "Try again" is enough. And as that button,
    // not before the page is connected: the press could not send the message then.
    if (cloud && otherModel && !ofSetup && keys?.model.provider === 'gemini')
      return mustQueue || keys.model.model === otherModel.model
        ? null
        : { label: `Switch to ${otherModel.name}`, onPress: () => changeModel(otherModel) };
    // The id of the model is in Settings only, which is closed during the set-up: there the panel offers each provider.
    if (cloud && what === 'model' && !ofSetup) return { label: 'Change model', href: '/settings#keys' };
    const details = { reason: MODEL_NEEDED, provider: cloud && what !== 'model' ? provider : null };
    const label = { 'add-key': 'Add key', login: cloud ? 'Change key' : 'Log in again', key: 'Change key', model: 'Change model' }[what];
    return { label, onOpen: () => void needModel({ details }, { onReady: () => {} }) };
  };
  /**
   * The chat goes back to before this message, whose turn did nothing, and the message goes out once more. The service of a hosted chat looks
   * too, and refuses when something was done. `afterWork`: the person sends it again also then.
   */
  const sendOnceMore = async (failed: NonNullable<typeof failedTurn>['message'], { auto = false, afterWork = false, before = '' } = {}) => {
    if (!sessionId) return;
    const again = sentAgain(failed.messageId);
    if (openFailure.current !== failed.messageId) return;
    setActionError(null);
    if (again.images.length < failed.images.length || (again.files?.length ?? 0) < (failed.files?.length ?? 0)) {
      return setActionError(
        `${before}That message had ${failed.files ? 'a file' : 'an image'}, and this page can no longer send it: attach it and send the message again.`,
      );
    }
    const draft = { text: failed.text, ...again };
    const unsureBefore = secondTry?.messageId === failed.messageId && secondTry.unsure;
    const thisTry = { sessionId, messageId: failed.messageId, draft };
    setTries((current) => withTry(current, { ...thisTry, going: true, unsure: unsureBefore }));
    const goBack = () => rewindToMessage({ sessionId, messageId: failed.messageId, ...(!afterWork && { ifNothingDone: true }) });
    try {
      // The key can be gone since: a person who presses gets the panel for it, and the page by itself opens nothing.
      await (auto ? goBack() : withModel(goBack));
    } catch (error) {
      if (error instanceof NoModelGiven)
        return setTries((current) =>
          unsureBefore ? withTry(current, { ...thisTry, going: false, unsure: true }) : withoutTry(current, sessionId),
        );
      const status = error instanceof ChatApiError ? error.status : null;
      // A sure answer to this try says nothing of an earlier one: that can have taken the chat back since.
      const unsure = unsureBefore || status === null || (status >= 500 && status !== 503);
      setTries((current) => (unsure ? withTry(current, { ...thisTry, going: false, unsure }) : withoutTry(current, sessionId)));
      // 404: the message is gone from the chat, so it was sent again already, or an earlier try took the chat back.
      // 409 also says that the chat is busy: another open page can have sent it just now. By itself, this page then sends nothing,
      // and the card has Send again. In a hosted chat it can also say that Madison did something for the message: nothing goes out then.
      if (status === 409 && (auto || openFailure.current !== failed.messageId)) return;
      if (status === 409 && !cloud) {
        if (await send(draft)) setTries((current) => withoutTry(current, sessionId));
      } else if (status !== 404) fail(error as Error);
      return;
    }
    // Sent here, and not by the queue: the message is gone from the chat now, and the person can leave this page.
    const message: QueuedMessage = { id: newDatabaseId(), sessionId, draft, replaces: true };
    const refusal = await deliver(draft, message.id);
    if (refusal) keepRefused(message, refusal, transcript.lastSeq);
    setTries((current) => withoutTry(current, sessionId));
  };
  // The chat went back after all: the message waits for "Send again". Another page can have sent it already, so nothing goes by itself.
  useEffect(() => {
    if (!secondTry?.unsure || secondTry.going || connection !== 'live') return;
    const { sessionId: of, messageId, draft } = secondTry;
    const at = transcript.items.findIndex((item) => item.kind === 'user' && item.messageId === messageId);
    // With a newer message after it, it stays in the chat.
    if (at !== -1 && !transcript.items.slice(at + 1).some((item) => item.kind === 'user')) return;
    setTries((current) => withoutTry(current, of));
    if (at === -1) setQueue((current) => [{ id: newDatabaseId(), sessionId: of, draft, replaces: true, held: true }, ...current]);
  }, [secondTry, connection, transcript.items]);
  const removeQueued = (id: string) => setQueue((current) => current.filter((message) => message.id !== id));
  const head = waiting[0] ?? null;
  const held =
    head !== null && (head.held || (refused?.id === head.id && (refused.atSeq === null || refused.atSeq === transcript.lastSeq)));
  // After a login failure nothing goes by itself: the next message would fail too. "Send again" removes the failure first.
  // The failed message left the chat, and is about to wait at the front: nothing goes before it.
  const wentBack =
    secondTry?.unsure === true && !transcript.items.some((item) => item.kind === 'user' && item.messageId === secondTry.messageId);
  const next =
    canChat &&
    sessionId !== null &&
    head &&
    !held &&
    !wentBack &&
    (!hold || head.replaces) &&
    !failedLogin &&
    pending === null &&
    !sendsAgain &&
    connection === 'live' &&
    !turnOpen({ transcript, liveSince })
      ? head
      : null;
  // When the open conversation's turn has ended, its first queued message goes. A refused one goes back to the front.
  useEffect(() => {
    if (!next || draining.current) return;
    draining.current = true;
    const atSeq = transcript.lastSeq;
    setQueue((current) => current.filter((message) => message.id !== next.id));
    void deliver(next.draft, next.id).then((error) => {
      draining.current = false;
      if (!error) return setRefused(null);
      keepRefused(next, error, atSeq);
    });
  });
  const respondTo = (requestId: string, resolution: ChatResolution) => {
    if (sessionId) {
      setActionError(null);
      respond.mutate({ sessionId, requestId, resolution });
    }
  };
  const openPlan = sessionId ? waitingPlan(transcript) : null;
  /** Kept with its conversation, so switching conversations closes it. */
  const [openReport, setOpenReport] = useState<{ sessionId: string; reportId: string } | null>(null);
  const reportBody = useRef<HTMLDivElement>(null);
  /** The conversation whose staged changes are open as a drawer (below `xl`); switching conversations closes it. */
  const [stagedDrawer, setStagedDrawer] = useState<string | null>(null);
  const reports = useMemo(() => (sessionId ? transcript.reports : {}), [sessionId, transcript.reports]);
  const shownReport = openReport && openReport.sessionId === sessionId ? (reports[openReport.reportId] ?? null) : null;
  const reportsContext = useMemo(
    () => ({
      reports,
      open: (reportId: string) => {
        if (sessionId) setOpenReport({ sessionId, reportId });
      },
    }),
    [reports, sessionId],
  );

  return (
    <ReportsProvider value={reportsContext}>
      {/* The app shell pads every page by one gutter; the chat's panels reach its edges, so it takes that padding back. The page never
          scrolls, only its columns do: `overflow-clip` also stops a scroll that a focus asks for. */}
      <div
        ref={layoutRef}
        className="relative -m-(--size-page-gutter) flex h-[calc(100%+2*var(--size-page-gutter))] min-h-0 overflow-clip text-foreground max-md:flex-col"
      >
        {ofSetup ? null : (
          <ConversationSidebar
            userId={userId}
            conversations={conversations}
            activeId={sessionId}
            drafting={chat.drafting}
            width={panelWidths.conversations}
            onCreate={() => {
              setActionError(null);
              chat.draft();
            }}
            onSelect={(id) => {
              setActionError(null);
              chat.select(id);
            }}
            onRename={chat.rename}
            onMarkUnread={seen.markUnread}
            onMarkRead={seen.markRead}
            onDelete={chat.remove}
            routines={routines.routines}
            onRunRoutine={runRoutine}
            onCreateRoutine={routines.create}
            onEditRoutine={routines.update}
            onDeleteRoutine={routines.remove}
            onSetRoutineEnabled={routines.setEnabled}
          />
        )}
        <section aria-label="Chat with Madison" className="flex min-h-0 min-w-0 flex-1 flex-col">
          {ofSetup ? (
            <div className="border-b border-border px-(--size-page-gutter) py-2">
              <Button asChild size="sm" variant="ghost">
                <Link href="/setup">
                  <ArrowLeft aria-hidden /> Back to the set-up
                </Link>
              </Button>
            </div>
          ) : null}
          <ChatThread
            transcript={transcript}
            state={state}
            clockAhead={clockAhead}
            loading={sessionId !== null && connection === 'loading'}
            onReload={
              // A chat that was open keeps its messages on screen.
              connection === 'failed' && transcript.lastSeq === 0
                ? () => {
                    writeConversationId(sessionId);
                    reload();
                  }
                : null
            }
            liveSince={liveSince}
            outgoing={pending}
            respondingTo={respond.isPending ? respond.variables.requestId : null}
            onRespond={respondTo}
            edit={canChat ? edit : null}
            onSignedIn={canChat ? resendAfterLogin : null}
            fix={canChat && toFix && (owner || (ownModel && toFix.what === 'model')) ? fixFor(toFix) : null}
            note={modelChange?.sessionId === sessionId ? { after: modelChange.after, message: modelChanged(modelChange.name) } : null}
            owner={owner}
            ofSetup={ofSetup}
            onTryAgain={canChat && failedTurn && !mustQueue && !needsOtherChat ? () => sendOnceMore(failedTurn.message) : null}
            sessionId={sessionId}
            cloud={cloud}
          />
          {/* In a low window the thread gives up its height first, then this block scrolls: the message box stays in reach. The room at its
              top is for the ring of a focus, which a scroll area cuts off. */}
          <div className="relative mx-auto -mt-1 min-h-0 w-full max-w-3xl space-y-2 overflow-y-auto px-(--size-page-gutter) pt-1 pb-(--size-page-gutter)">
            {sessionId && reconnectingAWhile && transcript.lastSeq > 0 ? (
              <p className="text-xs text-muted-foreground" role="status">
                Reconnecting to Madison…
              </p>
            ) : null}
            {sessionId ? (
              <StagedChangesBar
                sessionId={sessionId}
                busy={isBusy(transcript)}
                files={transcript.staged.length}
                published={new Set(transcript.published.flatMap(({ files }) => files)).size}
                plan={openPlan !== null}
                onReview={() => setStagedDrawer(sessionId)}
              />
            ) : null}
            {error ? <ErrorBanner message={error} /> : null}
            {canChat &&
            claudeLogin?.state === 'needed' &&
            (models.menu?.current?.provider ?? 'claude') === 'claude' &&
            !setupLoads &&
            setup?.modelNone !== true &&
            !failedLogin &&
            !pending ? (
              <ClaudeLoginCard login={claudeLogin} />
            ) : null}
            {sessionId && !ofSetup ? (
              <ChatContextBar
                key={sessionId}
                sessionId={sessionId}
                routineName={openRoutineName}
                adding={addingFollowUp}
                onCloseAdding={() => setAddingFollowUp(false)}
                onNewChat={() => {
                  setActionError(null);
                  chat.draft();
                }}
                onError={fail}
              />
            ) : null}
            {canChat && asksForModel ? (
              <ModelLine cloud={cloud} onOpen={() => needModel(modelAsk.error, { onReady: modelAsk.onReady })} />
            ) : null}
            <QueuedMessages
              messages={waiting}
              refusedId={
                head?.held
                  ? head.id
                  : refused?.atSeq === null
                    ? refused.id
                    : hold && sessionId && !head?.replaces
                      ? (head?.id ?? null)
                      : null
              }
              onRetry={() => {
                setActionError(null);
                setRefused(null);
                setQueue((current) => current.map((message) => (message.id === head?.id ? { ...message, held: undefined } : message)));
                if (!head?.replaces) setHold(null);
              }}
              onRemove={removeQueued}
            />
            {canChat ? (
              <Composer
                chatId={sessionId}
                createdChat={createdChat}
                busy={sessionId !== null && isBusy(transcript)}
                planMode={planMode}
                model={{
                  menu: models.menu,
                  failed: models.failed,
                  answered: sessionId ? transcript.model : null,
                  inChat: sessionId !== null,
                  keepsProvider: ofSetup,
                  open: modelsOpen,
                  onOpenChange: setModelsOpen,
                  onChoose: chooseModel,
                  onNeedModel: () =>
                    void needModel({ details: { reason: MODEL_NEEDED, provider: null } }, { onReady: () => void models.refresh() }),
                  onConnect: () => setConnecting(true),
                  onRetry: () => void models.refresh(),
                }}
                mcpServers={sessionId ? transcript.mcpServers : []}
                onShowMcp={changesMcp ? setMcpShown : undefined}
                customTools={sessionId ? transcript.customTools : []}
                seed={changeAsk ?? ask}
                onSend={submit}
                sendNow={sendNow}
                onPlanMode={changePlanMode}
                onInterrupt={() => {
                  if (sessionId) {
                    setActionError(null);
                    interrupt.mutate(sessionId);
                  }
                }}
                onFollowUp={sessionId && !ofSetup ? () => setAddingFollowUp(true) : undefined}
              />
            ) : (
              <AskForAccess to="let you send messages" />
            )}
          </div>
        </section>
        {sessionId ? (
          <StagedChangesSidebar
            key={sessionId}
            sessionId={sessionId}
            staged={transcript.staged}
            lastDecision={transcript.lastDecision}
            published={transcript.published}
            loading={connection === 'loading'}
            unread={connection === 'failed'}
            busy={isBusy(transcript)}
            deciding={decide.isPending}
            decisionError={decisionError?.sessionId === sessionId ? decisionError.message : null}
            width={panelWidths.staged}
            conflict={decisionError?.sessionId === sessionId && decisionError.of === transcript.staged ? decisionError.conflict : null}
            conflictAgain={decisionError?.again}
            onDecide={(decision, over) => {
              setActionError(null);
              // The files stay on screen while the answer to them is on its way.
              if (!over) setDecisionError(null);
              decidedOn.current = transcript.staged;
              decide.mutate({ sessionId, decision, version: transcript.stagedVersion, over }, { onSuccess: () => setDecisionError(null) });
            }}
            plan={
              openPlan
                ? {
                    request: openPlan,
                    pending: respond.isPending && respond.variables.requestId === openPlan.requestId,
                    onRespond: (resolution) => respondTo(openPlan.requestId, resolution),
                  }
                : null
            }
            reports={Object.values(reports)}
            onOpenReport={reportsContext.open}
            onAsk={
              canChat
                ? (text) => {
                    setChangeAsk({ token: newDatabaseId(), text });
                    setStagedDrawer(null);
                  }
                : undefined
            }
            drawerOpen={stagedDrawer === sessionId}
            onDrawerOpenChange={(open) => setStagedDrawer(open ? sessionId : null)}
          />
        ) : null}
        <ConnectProvider
          open={connecting}
          cloud={cloud}
          providers={models.menu?.connectable ?? []}
          onSaved={models.refresh}
          onClose={closeConnect}
        />
        {changesMcp ? <McpDrawer shown={mcpShown} onShow={setMcpShown} /> : null}
        <ReportDrawer report={shownReport ? reportViewOf(shownReport) : null} bodyRef={reportBody} onClose={() => setOpenReport(null)} />
      </div>
    </ReportsProvider>
  );
}
