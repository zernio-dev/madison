import type { SubjectKind } from '../kinds';

/** What an event automation acts about: the post that failed, the account that disconnected. */
export interface EventSubject {
  kind: SubjectKind;
  id: string;
  /** The social account the check is recorded under. */
  accountId: string;
}

type Payload = Record<string, unknown>;
type FactValue = string | number | boolean | null;

/** A value of the event a trigger's filter compares (`platform`, `error`). */
interface EventFact {
  name: string;
  type: 'string' | 'number' | 'boolean';
  description: string;
  /** Customer content (post text, a message): never recorded in a check for a team whose content retention is `none`. */
  content?: true;
}

/**
 * One Zernio event the engine can start an automation from. Client-safe. Every emitter of the event must reach
 * `queueWebhookPayload`; one that skips firing when nobody subscribes asks `eventHasListeners`, not
 * `teamHasWebhookForEvent` alone.
 */
interface SystemEvent {
  label: string;
  subjectKind: SubjectKind;
  facts: readonly EventFact[];
  subject(payload: Payload): EventSubject | null;
  /** Every fact's value in this payload, null when absent. */
  read(payload: Payload): Record<string, FactValue>;
  /** The alert a notify step sends. */
  describe(payload: Payload): { title: string; lines: string[] };
  /** The payload as queued: fields no fact or alert needs, and that can be large, are cut to stay under the queue's message limit. */
  slim(payload: Payload): Payload;
  /**
   * A notify step's own Slack post or email fires this event (`message.sent`): automations on it never hear the accounts
   * their team alerts through, or two of them could feed each other forever.
   */
  firedByAlerts?: true;
}

const record = (value: unknown): Payload | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Payload) : null;
const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);
const records = (value: unknown): Payload[] =>
  Array.isArray(value) ? value.map(record).filter((item): item is Payload => item !== null) : [];

const EXCERPT_LENGTH = 120;
const excerpt = (content: string | null) => (content && content.length > EXCERPT_LENGTH ? `${content.slice(0, EXCERPT_LENGTH)}…` : content);
const QUEUED_CONTENT_LENGTH = 2_000;

const postOf = (payload: Payload) => record(payload.post);
const platformsOf = (payload: Payload) => records(postOf(payload)?.platforms);
const accountOf = (payload: Payload) => record(payload.account);
const joined = (values: (string | null)[]) => values.filter((value): value is string => value !== null).join(', ') || null;

/** Customer metadata can be large and no alert reads it; facts read the content's first 2,000 characters. */
function slimPost(payload: Payload): Payload {
  const post = postOf(payload);
  if (!post) return payload;
  const { metadata: _metadata, ...rest } = post;
  const content = text(post.content);
  return { ...payload, post: { ...rest, ...(content && { content: content.slice(0, QUEUED_CONTENT_LENGTH) }) } };
}

const asIs = (payload: Payload) => payload;

const CONTENT_FACT = { name: 'content', type: 'string', description: 'The post text', content: true } as const;

/**
 * An event about a whole post (`post.failed`, `post.published`): the leg it names is the first whose status matches,
 * or the first leg, and the check is recorded under that leg's account.
 */
function wholePostEvent({ label, legStatus }: { label: string; legStatus?: string }): SystemEvent {
  const legOf = (payload: Payload) =>
    platformsOf(payload).find(({ status }) => !legStatus || status === legStatus) ?? platformsOf(payload)[0] ?? null;
  return {
    label,
    subjectKind: 'post',
    facts: [
      {
        name: 'platform',
        type: 'string',
        description: legStatus ? `The platform it ${legStatus} on (the first, when several)` : 'Its first platform',
      },
      { name: 'platforms', type: 'string', description: 'Every platform of the post, comma separated' },
      { name: 'accountId', type: 'string', description: 'The account of that platform' },
      { name: 'error', type: 'string', description: 'The error the platform gave, when it failed' },
      { name: 'errorCategory', type: 'string', description: "Zernio's category for that error" },
      CONTENT_FACT,
    ],
    subject(payload) {
      const id = text(postOf(payload)?.id);
      const accountId = text(legOf(payload)?.accountId);
      return id && accountId ? { kind: 'post', id, accountId } : null;
    },
    read(payload) {
      const leg = legOf(payload);
      return {
        platform: text(leg?.platform),
        platforms: joined(platformsOf(payload).map((platform) => text(platform.platform))),
        accountId: text(leg?.accountId),
        error: text(leg?.error),
        errorCategory: text(leg?.errorCategory),
        content: text(postOf(payload)?.content),
      };
    },
    describe(payload) {
      const content = excerpt(text(postOf(payload)?.content));
      const failures = platformsOf(payload)
        .filter(({ status }) => status === 'failed')
        .map((platform) => `• ${text(platform.platform) ?? 'platform'}: ${text(platform.error) ?? 'failed'}`);
      const urls = platformsOf(payload).flatMap((platform) =>
        text(platform.publishedUrl) ? [`• ${text(platform.platform)}: ${text(platform.publishedUrl)}`] : [],
      );
      return { title: label, lines: [...(content ? [`"${content}"`] : []), ...failures, ...urls] };
    },
    slim: slimPost,
  };
}

/** An event about one platform of a post (`post.platform.failed`): recorded under that platform's account. */
function postPlatformEvent(label: string): SystemEvent {
  const legOf = (payload: Payload) => record(payload.platform);
  return {
    label,
    subjectKind: 'post',
    facts: [
      { name: 'platform', type: 'string', description: 'The platform' },
      { name: 'accountId', type: 'string', description: 'The account it published from' },
      { name: 'username', type: 'string', description: "That account's handle" },
      { name: 'error', type: 'string', description: 'The error the platform gave, when it failed' },
      { name: 'errorCategory', type: 'string', description: "Zernio's category for that error" },
      { name: 'publishedUrl', type: 'string', description: "The post's URL on the platform, once published" },
      CONTENT_FACT,
    ],
    subject(payload) {
      const id = text(postOf(payload)?.id);
      const accountId = text(accountOf(payload)?.accountId);
      return id && accountId ? { kind: 'post', id, accountId } : null;
    },
    read(payload) {
      const leg = legOf(payload);
      return {
        platform: text(leg?.name),
        accountId: text(accountOf(payload)?.accountId),
        username: text(accountOf(payload)?.username),
        error: text(leg?.error),
        errorCategory: text(leg?.errorCategory),
        publishedUrl: text(leg?.publishedUrl),
        content: text(postOf(payload)?.content),
      };
    },
    describe(payload) {
      const leg = legOf(payload);
      const content = excerpt(text(postOf(payload)?.content));
      const detail = text(leg?.error) ?? text(leg?.publishedUrl);
      return {
        title: `${label} on ${text(leg?.name) ?? 'a platform'} (@${text(accountOf(payload)?.username) ?? 'account'})`,
        lines: [...(content ? [`"${content}"`] : []), ...(detail ? [detail] : [])],
      };
    },
    slim: slimPost,
  };
}

/** What a family entry adds to its shared facts: more facts, how to read them, and the alert's detail line. */
type ExtraFacts = { facts: EventFact[]; read(payload: Payload): Record<string, FactValue>; line(payload: Payload): string | null };

/** An event about a connected account (`account.connected`), with the facts of its own on top of the account's. */
function accountEvent({ label, extra }: { label: (name: string) => string; extra: ExtraFacts }): SystemEvent {
  return {
    label: label('An account'),
    subjectKind: 'account',
    facts: [
      { name: 'platform', type: 'string', description: "The account's platform" },
      { name: 'username', type: 'string', description: "The account's handle" },
      ...extra.facts,
    ],
    subject(payload) {
      const accountId = text(accountOf(payload)?.accountId);
      return accountId ? { kind: 'account', id: accountId, accountId } : null;
    },
    read(payload) {
      const account = accountOf(payload);
      return { platform: text(account?.platform), username: text(account?.username), ...extra.read(payload) };
    },
    describe(payload) {
      const account = accountOf(payload);
      const name = `${text(account?.displayName) ?? text(account?.username) ?? 'An account'} (${text(account?.platform) ?? 'account'})`;
      const line = extra.line(payload);
      return { title: label(name), lines: line ? [line] : [] };
    },
    slim: asIs,
  };
}

const noExtra: ExtraFacts = { facts: [], read: () => ({}), line: () => null };

const adObjectOf = (payload: Payload) => record(payload.adObject);
const adAccountOf = (payload: Payload) => record(payload.adAccount);
const reasonsOf = (value: unknown) => joined(records(record(value)?.reasons).map((reason) => text(reason.message)));
const statusTransitionLine = (payload: Payload) =>
  `${text(record(payload.status)?.previous) ?? '?'} → ${text(record(payload.status)?.current) ?? '?'}`;
const sortedCodes = (value: unknown) =>
  (Array.isArray(value) ? value.filter((code): code is string => typeof code === 'string') : []).sort().join(', ');
function campaignStatusLine(payload: Payload): string {
  const campaign = record(payload.campaign);
  const name = text(campaign?.name) ?? text(campaign?.platformCampaignId) ?? 'Campaign';
  const reasons = sortedCodes(record(payload.reasons)?.current);
  return `${name}: ${statusTransitionLine(payload)}${reasons ? ` (${reasons})` : ''}`;
}

/**
 * An event about an ad, ad set, campaign or ad account (`ad.review.rejected`): the subject is the platform object, and
 * the check is recorded under the ads connection's account.
 */
function adEvent({
  label,
  objectId,
  extra,
}: {
  label: string;
  objectId: (payload: Payload) => string | null;
  extra: ExtraFacts;
}): SystemEvent {
  return {
    label,
    subjectKind: 'ad_object',
    facts: [
      { name: 'platform', type: 'string', description: 'The ads platform' },
      { name: 'adAccountId', type: 'string', description: "The platform's ad account id" },
      ...extra.facts,
    ],
    subject(payload) {
      const id = objectId(payload);
      const accountId = text(accountOf(payload)?.accountId);
      return id && accountId ? { kind: 'ad_object', id, accountId } : null;
    },
    read(payload) {
      const adAccountId =
        text(adObjectOf(payload)?.platformAdAccountId) ?? text(adAccountOf(payload)?.platformAdAccountId) ?? text(payload.adAccountId);
      return { platform: text(accountOf(payload)?.platform), adAccountId, ...extra.read(payload) };
    },
    describe(payload) {
      const line = extra.line(payload);
      return { title: label, lines: line ? [line] : [] };
    },
    slim: asIs,
  };
}

const adObjectFacts: EventFact[] = [
  { name: 'level', type: 'string', description: '`CAMPAIGN`, `AD_SET` or `AD`' },
  { name: 'name', type: 'string', description: "The ad object's name, when the platform gives it" },
];
const readAdObject = (payload: Payload) => ({ level: text(adObjectOf(payload)?.level), name: text(adObjectOf(payload)?.name) });

const storeOf = (payload: Payload) => record(payload.store);
const orderOf = (payload: Payload) => record(payload.resource);

/** An order event of a connected store (`commerce.order.created`): no customer content and no amount, by design of the payload. */
function orderEvent(label: string): SystemEvent {
  return {
    label,
    subjectKind: 'order',
    facts: [
      { name: 'platform', type: 'string', description: "The store's platform (`shopify`, `woocommerce`)" },
      { name: 'status', type: 'string', description: "Zernio's order status" },
      { name: 'platformStatus', type: 'string', description: "The store's own status (fulfillment on Shopify)" },
      { name: 'shopId', type: 'string', description: "The store's id on its platform" },
    ],
    subject(payload) {
      const id = text(orderOf(payload)?.id);
      const accountId = text(storeOf(payload)?.accountId);
      return id && accountId ? { kind: 'order', id, accountId } : null;
    },
    read(payload) {
      return {
        platform: text(storeOf(payload)?.platform),
        status: text(orderOf(payload)?.status),
        platformStatus: text(orderOf(payload)?.platformStatus),
        shopId: text(storeOf(payload)?.shopId),
      };
    },
    describe(payload) {
      const status = text(orderOf(payload)?.status) ?? text(orderOf(payload)?.platformStatus);
      return {
        title: label,
        lines: [
          `Order ${text(orderOf(payload)?.id) ?? '?'} on ${text(storeOf(payload)?.platform) ?? 'the store'}${status ? ` (${status})` : ''}`,
        ],
      };
    },
    slim: asIs,
  };
}

/** A post made outside Zernio, found by the external sync: its id is the platform's, not a Zernio post's. */
const externalPostEvent: SystemEvent = {
  label: 'A post was published outside Zernio',
  subjectKind: 'post',
  facts: [
    { name: 'platform', type: 'string', description: 'The platform' },
    { name: 'username', type: 'string', description: "The account's handle" },
    { name: 'mediaType', type: 'string', description: "The post's media type" },
    { name: 'url', type: 'string', description: "The post's URL on the platform" },
    CONTENT_FACT,
  ],
  subject(payload) {
    const id = text(postOf(payload)?.id);
    const accountId = text(accountOf(payload)?.accountId) ?? text(postOf(payload)?.accountId);
    return id && accountId ? { kind: 'post', id, accountId } : null;
  },
  read(payload) {
    const post = postOf(payload);
    return {
      platform: text(post?.platform),
      username: text(accountOf(payload)?.username),
      mediaType: text(post?.mediaType),
      url: text(post?.url),
      content: text(post?.content),
    };
  },
  describe(payload) {
    const post = postOf(payload);
    const content = excerpt(text(post?.content));
    return {
      title: `A post was published outside Zernio on ${text(post?.platform) ?? 'a platform'} (@${text(accountOf(payload)?.username) ?? 'account'})`,
      lines: [...(content ? [`"${content}"`] : []), ...(text(post?.url) ? [text(post?.url)!] : [])],
    };
  },
  slim(payload) {
    const post = postOf(payload);
    if (!post) return payload;
    const { mediaItems: _mediaItems, ...rest } = post;
    const content = text(post.content);
    return { ...payload, post: { ...rest, ...(content && { content: content.slice(0, QUEUED_CONTENT_LENGTH) }) } };
  },
};

const conversationOf = (payload: Payload) => record(payload.conversation);
const messageOf = (payload: Payload) => record(payload.message);
const bool = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null);
const num = (value: unknown): number | null => (typeof value === 'number' ? value : null);
/** The connection's id; some channels send an empty one, which records nothing. */
const connectionIdOf = (payload: Payload) => text(accountOf(payload)?.accountId) ?? text(accountOf(payload)?.id);

/** Channel metadata (email headers, flow replies) and attachments can be large, and no fact or alert reads them. */
function slimConversation(payload: Payload): Payload {
  const { metadata: _metadata, ...rest } = payload;
  const message = messageOf(payload);
  if (!message) return rest;
  const { attachments, ...messageRest } = message;
  const content = text(message.text);
  return {
    ...rest,
    message: {
      ...messageRest,
      attachments: Array.isArray(attachments) ? attachments.map(() => ({})) : [],
      ...(content && { text: content.slice(0, QUEUED_CONTENT_LENGTH) }),
    },
  };
}

/** An event in an inbox conversation (`message.received`): the conversation is the subject, under its connection. */
function conversationEvent({ label, extra }: { label: string; extra: ExtraFacts }): SystemEvent {
  return {
    label,
    subjectKind: 'conversation',
    facts: [
      { name: 'platform', type: 'string', description: 'The channel (`instagram`, `whatsapp`, `sms`…)' },
      { name: 'accountUsername', type: 'string', description: "The connected account's handle" },
      { name: 'participantName', type: 'string', description: "The other person's name", content: true },
      { name: 'participantUsername', type: 'string', description: "The other person's handle or number", content: true },
      ...extra.facts,
    ],
    subject(payload) {
      const id = text(conversationOf(payload)?.id);
      const accountId = connectionIdOf(payload);
      return id && accountId ? { kind: 'conversation', id, accountId } : null;
    },
    read(payload) {
      const conversation = conversationOf(payload);
      return {
        platform: text(accountOf(payload)?.platform) ?? text(conversation?.platform),
        accountUsername: text(accountOf(payload)?.username),
        participantName: text(conversation?.participantName),
        participantUsername: text(conversation?.participantUsername),
        ...extra.read(payload),
      };
    },
    describe(payload) {
      const conversation = conversationOf(payload);
      const who = text(conversation?.participantName) ?? text(conversation?.participantUsername) ?? 'someone';
      const line = extra.line(payload);
      return { title: `${label} (${text(accountOf(payload)?.platform) ?? 'inbox'}, ${who})`, lines: line ? [line] : [] };
    },
    slim: slimConversation,
  };
}

const messageText = (payload: Payload) => text(messageOf(payload)?.text);
const hasAttachments = (payload: Payload) => {
  const attachments = messageOf(payload)?.attachments;
  return Array.isArray(attachments) ? attachments.length > 0 : null;
};
const MESSAGE_FACTS: EventFact[] = [
  { name: 'text', type: 'string', description: 'The message text', content: true },
  { name: 'hasAttachments', type: 'boolean', description: 'Whether it carries media or files' },
];
const readMessage = (payload: Payload) => ({ text: messageText(payload), hasAttachments: hasAttachments(payload) });
const messageLine = (payload: Payload) => excerpt(messageText(payload));

const callOf = (payload: Payload) => record(payload.call);

/** A call (`call.ended`): the call is the subject, under the number's connection. */
function callEvent({ label, extra }: { label: string; extra: ExtraFacts }): SystemEvent {
  return {
    label,
    subjectKind: 'call',
    facts: [
      { name: 'direction', type: 'string', description: '`inbound` or `outbound`' },
      { name: 'from', type: 'string', description: "The caller's number", content: true },
      { name: 'to', type: 'string', description: 'The number called' },
      ...extra.facts,
    ],
    subject(payload) {
      const id = text(callOf(payload)?.id);
      const accountId = text(callOf(payload)?.accountId) ?? connectionIdOf(payload);
      return id && accountId ? { kind: 'call', id, accountId } : null;
    },
    read(payload) {
      const call = callOf(payload);
      return { direction: text(call?.direction), from: text(call?.from), to: text(call?.to), ...extra.read(payload) };
    },
    describe(payload) {
      const call = callOf(payload);
      const line = extra.line(payload);
      return {
        title: `${label} (${text(call?.direction) ?? 'call'} ${text(call?.from) ?? '?'} → ${text(call?.to) ?? '?'})`,
        lines: line ? [line] : [],
      };
    },
    slim: asIs,
  };
}

const trackedEmailOf = (payload: Payload) => record(payload.email);

/** An event about an email sent with tracking (`email.opened`): the tracked email is the subject, under its mailbox. */
function trackedEmailEvent({ label, extra }: { label: string; extra: ExtraFacts }): SystemEvent {
  return {
    label,
    subjectKind: 'email',
    facts: [
      { name: 'platform', type: 'string', description: "The mailbox's provider (`google`, `microsoft`, `imap`)" },
      { name: 'mailbox', type: 'string', description: 'The mailbox it was sent from' },
      ...extra.facts,
    ],
    subject(payload) {
      const id = text(trackedEmailOf(payload)?.trackingId);
      const accountId = connectionIdOf(payload);
      return id && accountId ? { kind: 'email', id, accountId } : null;
    },
    read(payload) {
      return { platform: text(accountOf(payload)?.platform), mailbox: text(accountOf(payload)?.username), ...extra.read(payload) };
    },
    describe(payload) {
      const line = extra.line(payload);
      return { title: `${label} (${text(accountOf(payload)?.username) ?? 'mailbox'})`, lines: line ? [line] : [] };
    },
    slim: asIs,
  };
}

const replyOf = (payload: Payload) => record(payload.reply);
const replyText = (payload: Payload) => text(record(replyOf(payload)?.clean)?.text);

/** A reply can be long: facts read its first 2,000 characters. */
function slimReply(payload: Payload): Payload {
  const reply = replyOf(payload);
  const content = replyText(payload);
  if (!reply || !content) return payload;
  return { ...payload, reply: { ...reply, clean: { ...record(reply.clean), text: content.slice(0, QUEUED_CONTENT_LENGTH) } } };
}

const mentionOf = (payload: Payload) => record(payload.mention);

const mentionEvent: SystemEvent = {
  label: 'Someone mentioned an account',
  subjectKind: 'mention',
  facts: [
    { name: 'platform', type: 'string', description: 'The platform (`instagram`, `facebook`, `linkedin`)' },
    {
      name: 'type',
      type: 'string',
      description: 'Where the mention is (`caption`, `post`, `comment`), null when the platform does not say',
    },
    { name: 'content', type: 'string', description: 'The text that mentions the account', content: true },
    { name: 'authorName', type: 'string', description: 'Who mentioned it', content: true },
    { name: 'authorUsername', type: 'string', description: 'Their handle', content: true },
  ],
  subject(payload) {
    const id = text(mentionOf(payload)?.id);
    const accountId = connectionIdOf(payload);
    return id && accountId ? { kind: 'mention', id, accountId } : null;
  },
  read(payload) {
    const mention = mentionOf(payload);
    return {
      platform: text(mention?.platform),
      type: text(mention?.type),
      content: text(mention?.content),
      authorName: text(mention?.authorName),
      authorUsername: text(mention?.authorUsername),
    };
  },
  describe(payload) {
    const mention = mentionOf(payload);
    const who = text(mention?.authorName) ?? text(mention?.authorUsername) ?? 'Someone';
    const content = excerpt(text(mention?.content));
    return {
      title: `${who} mentioned @${text(accountOf(payload)?.username) ?? 'account'} on ${text(mention?.platform) ?? 'a platform'}`,
      lines: [...(content ? [`"${content}"`] : []), ...(text(mention?.permalink) ? [text(mention?.permalink)!] : [])],
    };
  },
  slim(payload) {
    const mention = mentionOf(payload);
    const content = text(mention?.content);
    return mention && content ? { ...payload, mention: { ...mention, content: content.slice(0, QUEUED_CONTENT_LENGTH) } } : payload;
  },
};

export const SYSTEM_EVENT_TYPES = [
  'post.failed',
  'post.partial',
  'post.published',
  'post.scheduled',
  'post.recycled',
  'post.platform.published',
  'post.platform.failed',
  'post.platform.deleted',
  'post.external.created',
  'account.connected',
  'account.disconnected',
  'account.permissions_changed',
  'account.rate_limited',
  'account.ads.sync_failed',
  'ad.status_changed',
  'ad.review.rejected',
  'ad.delivery_issue',
  'campaign.budget.depleted',
  'ad_account.status_changed',
  'campaign.status_changed',
  'whatsapp.template.status_updated',
  'whatsapp.account.quality_updated',
  'commerce.order.created',
  'commerce.order.updated',
  'commerce.order.refunded',
  'message.received',
  'message.sent',
  'message.failed',
  'conversation.started',
  'reaction.received',
  'referral.received',
  'comment.received',
  'mention.received',
  'review.new',
  'call.received',
  'call.ended',
  'call.failed',
  'call.recording_ready',
  'lead.received',
  'email.opened',
  'email.link_clicked',
  'email.thread_replied',
] as const;
type SystemEventType = (typeof SYSTEM_EVENT_TYPES)[number];

const SYSTEM_EVENTS: Record<SystemEventType, SystemEvent> = {
  'post.failed': wholePostEvent({ label: 'A post failed to publish', legStatus: 'failed' }),
  'post.partial': wholePostEvent({ label: 'A post published on some platforms and failed on others', legStatus: 'failed' }),
  'post.published': wholePostEvent({ label: 'A post was published', legStatus: 'published' }),
  'post.scheduled': wholePostEvent({ label: 'A post was scheduled' }),
  'post.recycled': wholePostEvent({ label: 'A post was recycled into a new one' }),
  'post.platform.published': postPlatformEvent('A post was published on one platform'),
  'post.platform.failed': postPlatformEvent('A post failed on one platform'),
  'post.platform.deleted': postPlatformEvent('A published post was deleted'),
  'post.external.created': externalPostEvent,
  'account.connected': accountEvent({ label: (name) => `${name} connected`, extra: noExtra }),
  'account.disconnected': accountEvent({
    label: (name) => `${name} disconnected`,
    extra: {
      facts: [
        { name: 'reason', type: 'string', description: 'Why it disconnected' },
        { name: 'disconnectionType', type: 'string', description: '`intentional` (someone disconnected it) or `unintentional`' },
      ],
      read: (payload) => ({ reason: text(accountOf(payload)?.reason), disconnectionType: text(accountOf(payload)?.disconnectionType) }),
      line: (payload) => text(accountOf(payload)?.reason) ?? 'Reconnect it to keep publishing.',
    },
  }),
  'account.permissions_changed': accountEvent({
    label: (name) => `${name} lost permissions`,
    extra: {
      facts: [
        { name: 'reason', type: 'string', description: 'Why its permissions changed' },
        { name: 'missingScopeAreas', type: 'string', description: 'What it can no longer do, comma separated' },
      ],
      read: (payload) => ({
        reason: text(payload.reason),
        missingScopeAreas: joined((Array.isArray(payload.missingScopeAreas) ? payload.missingScopeAreas : []).map(text)),
      }),
      line: (payload) => text(payload.reason),
    },
  }),
  'account.rate_limited': accountEvent({
    label: (name) => `${name} is cooling down from sending`,
    extra: {
      facts: [
        { name: 'reason', type: 'string', description: '`recipient_burst`, `provider_rejection`, `bounces` or `daily_cap`' },
        { name: 'cooldownMinutes', type: 'number', description: 'How long it waits before sending again' },
      ],
      read: (payload) => ({
        reason: text(payload.reason),
        cooldownMinutes: typeof payload.cooldownMinutes === 'number' ? payload.cooldownMinutes : null,
      }),
      line: (payload) => (text(payload.resetsAt) ? `Sends again at ${text(payload.resetsAt)}` : null),
    },
  }),
  'account.ads.sync_failed': adEvent({
    label: 'An ad account stopped syncing',
    objectId: (payload) => text(adAccountOf(payload)?.platformAdAccountId),
    extra: {
      facts: [
        { name: 'errorCategory', type: 'string', description: '`ad_account_not_listed`, `ad_account_inactive`, `sync_error` or `stale`' },
        { name: 'failureCount', type: 'number', description: 'Failed syncs in a row' },
      ],
      read: (payload) => {
        const sync = record(payload.sync);
        return {
          errorCategory: text(sync?.errorCategory),
          failureCount: typeof sync?.failureCount === 'number' ? sync.failureCount : null,
        };
      },
      line: (payload) => text(record(payload.sync)?.error),
    },
  }),
  'ad.status_changed': adEvent({
    label: 'An ad object changed status',
    objectId: (payload) => text(adObjectOf(payload)?.platformId),
    extra: {
      facts: [...adObjectFacts, { name: 'status', type: 'string', description: "The platform's new status" }],
      read: (payload) => ({ ...readAdObject(payload), status: text(record(payload.status)?.raw) }),
      line: (payload) => text(record(payload.status)?.raw),
    },
  }),
  'ad.review.rejected': adEvent({
    label: 'An ad was rejected in review',
    objectId: (payload) => text(adObjectOf(payload)?.adId) ?? text(adObjectOf(payload)?.platformId),
    extra: {
      facts: [...adObjectFacts, { name: 'reasons', type: 'string', description: "The platform's reasons, comma separated" }],
      read: (payload) => ({ ...readAdObject(payload), reasons: reasonsOf(payload.review) }),
      line: (payload) => reasonsOf(payload.review),
    },
  }),
  'ad.delivery_issue': adEvent({
    label: 'An ad has a delivery issue',
    objectId: (payload) => text(adObjectOf(payload)?.adId) ?? text(adObjectOf(payload)?.platformId),
    extra: {
      facts: [...adObjectFacts, { name: 'reasons', type: 'string', description: "The platform's reasons, comma separated" }],
      read: (payload) => ({ ...readAdObject(payload), reasons: reasonsOf(payload.issue) }),
      line: (payload) => reasonsOf(payload.issue),
    },
  }),
  'campaign.budget.depleted': adEvent({
    label: 'A campaign ran out of budget',
    objectId: (payload) => text(adObjectOf(payload)?.platformId),
    extra: { facts: adObjectFacts, read: readAdObject, line: (payload) => text(adObjectOf(payload)?.name) },
  }),
  'ad_account.status_changed': adEvent({
    label: 'An ad account changed status',
    objectId: (payload) => text(adAccountOf(payload)?.platformAdAccountId),
    extra: {
      facts: [
        { name: 'status', type: 'string', description: '`active`, `restricted`, `disabled` or `closed`' },
        { name: 'previousStatus', type: 'string', description: 'Its status before' },
      ],
      read: (payload) => ({ status: text(record(payload.status)?.current), previousStatus: text(record(payload.status)?.previous) }),
      line: statusTransitionLine,
    },
  }),
  'campaign.status_changed': adEvent({
    label: 'A campaign changed status',
    objectId: (payload) => text(record(payload.campaign)?.platformCampaignId),
    extra: {
      facts: [
        { name: 'status', type: 'string', description: "The platform's status now (Google `primary_status`, Meta `effective_status`)" },
        { name: 'previousStatus', type: 'string', description: 'Its status before' },
        { name: 'reasons', type: 'string', description: "Google's status reasons now, sorted and comma separated, empty when none" },
        { name: 'previousReasons', type: 'string', description: 'Its status reasons before' },
        { name: 'name', type: 'string', description: "The campaign's name, when the platform gives it" },
      ],
      read: (payload) => {
        const status = record(payload.status);
        const reasons = record(payload.reasons);
        return {
          status: text(status?.current),
          previousStatus: text(status?.previous),
          reasons: sortedCodes(reasons?.current),
          previousReasons: sortedCodes(reasons?.previous),
          name: text(record(payload.campaign)?.name),
        };
      },
      line: campaignStatusLine,
    },
  }),
  'whatsapp.template.status_updated': accountEvent({
    label: (name) => `A WhatsApp template of ${name} changed status`,
    extra: {
      facts: [
        { name: 'templateName', type: 'string', description: "The template's name" },
        { name: 'status', type: 'string', description: 'Its new status' },
        { name: 'reason', type: 'string', description: "Meta's reason, when it gives one" },
      ],
      read: (payload) => {
        const template = record(payload.template);
        return { templateName: text(template?.name), status: text(template?.status), reason: text(template?.reason) };
      },
      line: (payload) => {
        const template = record(payload.template);
        return `${text(template?.name) ?? 'template'}: ${text(template?.status) ?? '?'}${text(template?.reason) ? ` (${text(template?.reason)})` : ''}`;
      },
    },
  }),
  'whatsapp.account.quality_updated': accountEvent({
    label: (name) => `The WhatsApp quality of ${name} changed`,
    extra: {
      facts: [
        { name: 'qualityRating', type: 'string', description: 'The new quality rating' },
        { name: 'previousQualityRating', type: 'string', description: 'The rating before' },
        { name: 'messagingLimitTier', type: 'string', description: 'The new messaging limit tier' },
      ],
      read: (payload) => {
        const quality = record(payload.quality);
        return {
          qualityRating: text(quality?.qualityRating),
          previousQualityRating: text(quality?.previousQualityRating),
          messagingLimitTier: text(quality?.messagingLimitTier),
        };
      },
      line: (payload) =>
        `${text(record(payload.quality)?.previousQualityRating) ?? '?'} → ${text(record(payload.quality)?.qualityRating) ?? '?'}`,
    },
  }),
  'commerce.order.created': orderEvent('A new order came in'),
  'commerce.order.updated': orderEvent('An order changed'),
  'commerce.order.refunded': orderEvent('An order was refunded'),
  'message.received': conversationEvent({
    label: 'A message came in',
    extra: { facts: MESSAGE_FACTS, read: readMessage, line: messageLine },
  }),
  'message.sent': {
    ...conversationEvent({
      label: 'A message was sent',
      extra: {
        facts: [
          ...MESSAGE_FACTS,
          {
            name: 'sentVia',
            type: 'string',
            description:
              "What sent it (`human`, `api`, `broadcast`, `sequence`, `workflow`, `comment_automation`, `bulk-api`), null when sent from the platform's own app",
          },
        ],
        read: (payload) => ({ ...readMessage(payload), sentVia: text(messageOf(payload)?.sentVia) }),
        line: messageLine,
      },
    }),
    firedByAlerts: true,
  },
  'message.failed': conversationEvent({
    label: 'A message failed to deliver',
    extra: {
      facts: [
        { name: 'errorCode', type: 'string', description: "The channel's error code" },
        { name: 'errorMessage', type: 'string', description: "The channel's error message" },
        { name: 'text', type: 'string', description: 'The message text', content: true },
      ],
      read: (payload) => {
        const error = record(payload.error);
        return {
          errorCode: error?.code === undefined || error.code === null ? null : String(error.code),
          errorMessage: text(error?.message) ?? text(error?.title),
          text: messageText(payload),
        };
      },
      line: (payload) => text(record(payload.error)?.message) ?? text(record(payload.error)?.title),
    },
  }),
  'conversation.started': conversationEvent({
    label: 'A new conversation started',
    extra: {
      facts: [{ name: 'fromAd', type: 'boolean', description: 'Whether it started from an ad' }],
      read: (payload) => ({ fromAd: conversationOf(payload)?.adAttribution ? true : false }),
      line: () => null,
    },
  }),
  'reaction.received': conversationEvent({
    label: 'Someone reacted to a message',
    extra: {
      facts: [
        { name: 'emoji', type: 'string', description: 'The reaction' },
        { name: 'action', type: 'string', description: '`added` or `removed`' },
      ],
      read: (payload) => ({ emoji: text(record(payload.reaction)?.emoji), action: text(record(payload.reaction)?.action) }),
      line: (payload) => text(record(payload.reaction)?.emoji),
    },
  }),
  'referral.received': conversationEvent({
    label: 'Someone messaged from an ad or link',
    extra: {
      facts: [
        { name: 'source', type: 'string', description: 'Where they came from (`ADS`, `SHORTLINK`…)' },
        { name: 'ref', type: 'string', description: "The link's ref parameter" },
        { name: 'adId', type: 'string', description: "The ad's id, when from an ad" },
      ],
      read: (payload) => {
        const referral = record(payload.referral);
        return { source: text(referral?.source), ref: text(referral?.ref), adId: text(referral?.ad_id) };
      },
      line: (payload) => text(record(record(payload.referral)?.ads_context_data)?.ad_title) ?? text(record(payload.referral)?.headline),
    },
  }),
  'comment.received': {
    label: 'A comment came in',
    subjectKind: 'comment',
    facts: [
      { name: 'platform', type: 'string', description: 'The platform' },
      { name: 'text', type: 'string', description: 'The comment text', content: true },
      { name: 'authorUsername', type: 'string', description: "The commenter's handle", content: true },
      { name: 'isReply', type: 'boolean', description: 'Whether it replies to another comment' },
      { name: 'isLive', type: 'boolean', description: 'Whether it was on a live video' },
      { name: 'onAd', type: 'boolean', description: 'Whether it was on an ad' },
      { name: 'platformPostId', type: 'string', description: "The post's id on the platform" },
    ],
    subject(payload) {
      const id = text(record(payload.comment)?.id);
      const accountId = connectionIdOf(payload);
      return id && accountId ? { kind: 'comment', id, accountId } : null;
    },
    read(payload) {
      const comment = record(payload.comment);
      return {
        platform: text(comment?.platform),
        text: text(comment?.text),
        authorUsername: text(record(comment?.author)?.username),
        isReply: bool(comment?.isReply),
        isLive: bool(comment?.isLive) ?? false,
        onAd: comment?.ad ? true : false,
        platformPostId: text(comment?.platformPostId),
      };
    },
    describe(payload) {
      const comment = record(payload.comment);
      const who = text(record(comment?.author)?.username) ?? 'someone';
      const content = excerpt(text(comment?.text));
      return {
        title: `A comment came in on ${text(comment?.platform) ?? 'a post'} from ${who}`,
        lines: [
          ...(content ? [`"${content}"`] : []),
          ...(text(record(payload.post)?.permalink) ? [text(record(payload.post)?.permalink)!] : []),
        ],
      };
    },
    slim: asIs,
  },
  'mention.received': mentionEvent,
  'review.new': {
    label: 'A new review came in',
    subjectKind: 'review',
    facts: [
      { name: 'platform', type: 'string', description: 'The platform (`googlebusiness`, `facebook`)' },
      { name: 'rating', type: 'number', description: 'Its stars, 1 to 5' },
      { name: 'text', type: 'string', description: 'The review text', content: true },
      { name: 'hasReply', type: 'boolean', description: 'Whether it already has a reply' },
    ],
    subject(payload) {
      const id = text(record(payload.review)?.id);
      const accountId = connectionIdOf(payload);
      return id && accountId ? { kind: 'review', id, accountId } : null;
    },
    read(payload) {
      const review = record(payload.review);
      return { platform: text(review?.platform), rating: num(review?.rating), text: text(review?.text), hasReply: bool(review?.hasReply) };
    },
    describe(payload) {
      const review = record(payload.review);
      const content = excerpt(text(review?.text));
      return {
        title: `A ${num(review?.rating) ?? '?'}-star review came in on ${text(review?.platform) ?? 'a platform'}`,
        lines: content ? [`"${content}"`] : [],
      };
    },
    slim: asIs,
  },
  'call.received': callEvent({ label: 'A call came in', extra: noExtra }),
  'call.ended': callEvent({
    label: 'A call ended',
    extra: {
      facts: [
        { name: 'durationSeconds', type: 'number', description: 'How long it lasted' },
        { name: 'endReason', type: 'string', description: 'Why it ended' },
        { name: 'isVoicemail', type: 'boolean', description: 'Whether it went to voicemail' },
      ],
      read: (payload) => ({
        durationSeconds: num(callOf(payload)?.durationSeconds),
        endReason: text(callOf(payload)?.endReason),
        isVoicemail: bool(callOf(payload)?.isVoicemail),
      }),
      line: (payload) => (num(callOf(payload)?.durationSeconds) === null ? null : `${num(callOf(payload)?.durationSeconds)}s`),
    },
  }),
  'call.failed': callEvent({
    label: 'A call failed',
    extra: {
      facts: [{ name: 'errorMessage', type: 'string', description: 'Why it failed' }],
      read: (payload) => ({ errorMessage: text(record(callOf(payload)?.error)?.message) }),
      line: (payload) => text(record(callOf(payload)?.error)?.message),
    },
  }),
  'call.recording_ready': callEvent({
    label: 'A call recording is ready',
    extra: {
      facts: [{ name: 'isVoicemail', type: 'boolean', description: 'Whether it is a voicemail' }],
      read: (payload) => ({ isVoicemail: bool(callOf(payload)?.isVoicemail) }),
      line: (payload) => text(record(payload.recording)?.url),
    },
  }),
  'lead.received': {
    label: 'A new lead came in',
    subjectKind: 'lead',
    facts: [
      { name: 'formName', type: 'string', description: "The lead form's name" },
      { name: 'formId', type: 'string', description: "The lead form's id" },
      { name: 'adId', type: 'string', description: 'The ad it came from, null when organic' },
      { name: 'campaignId', type: 'string', description: 'The campaign it came from' },
      { name: 'isOrganic', type: 'boolean', description: 'Whether it came without an ad' },
    ],
    subject(payload) {
      const id = text(record(payload.lead)?.id);
      const accountId = connectionIdOf(payload);
      return id && accountId ? { kind: 'lead', id, accountId } : null;
    },
    read(payload) {
      const lead = record(payload.lead);
      return {
        formName: text(lead?.formName),
        formId: text(lead?.formId),
        adId: text(lead?.adId),
        campaignId: text(lead?.campaignId),
        isOrganic: bool(lead?.isOrganic),
      };
    },
    describe(payload) {
      return { title: `A new lead came in from ${text(record(payload.lead)?.formName) ?? 'a form'}`, lines: [] };
    },
    slim(payload) {
      const lead = record(payload.lead);
      if (!lead) return payload;
      const { fields: _fields, ...rest } = lead;
      return { ...payload, lead: rest };
    },
  },
  'email.opened': trackedEmailEvent({
    label: 'A tracked email was opened',
    extra: {
      facts: [{ name: 'count', type: 'number', description: 'Times it was opened so far, this one included' }],
      read: (payload) => ({ count: num(record(payload.open)?.count) }),
      line: (payload) => (num(record(payload.open)?.count) === null ? null : `Opened ${num(record(payload.open)?.count)} times`),
    },
  }),
  'email.link_clicked': trackedEmailEvent({
    label: 'A link in a tracked email was clicked',
    extra: {
      facts: [
        { name: 'url', type: 'string', description: 'The link followed' },
        { name: 'count', type: 'number', description: 'Clicks on the email so far, this one included' },
      ],
      read: (payload) => ({ url: text(record(payload.click)?.url), count: num(record(payload.click)?.count) }),
      line: (payload) => text(record(payload.click)?.url),
    },
  }),
  'email.thread_replied': {
    ...trackedEmailEvent({
      label: 'Someone replied to a tracked email',
      extra: {
        facts: [
          { name: 'from', type: 'string', description: 'The address that replied', content: true },
          { name: 'text', type: 'string', description: "The reply's new text, without the quoted history", content: true },
          { name: 'count', type: 'number', description: 'Replies in the thread so far, this one included' },
        ],
        read: (payload) => ({
          from: text(record(replyOf(payload)?.from)?.email),
          text: replyText(payload),
          count: num(replyOf(payload)?.count),
        }),
        line: (payload) => excerpt(replyText(payload)),
      },
    }),
    slim: slimReply,
  },
};

export function systemEvent(event: string): SystemEvent | null {
  return Object.hasOwn(SYSTEM_EVENTS, event) ? SYSTEM_EVENTS[event as SystemEventType] : null;
}
