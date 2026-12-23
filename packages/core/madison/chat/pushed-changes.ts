import { and, desc, eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { isCredentialName } from '@madison/errors/redact';

import { redactLogFields } from '../../api/redact-log-fields';
import { madisonAuthUsers } from '../../db/schema/madison-auth';
import { madisonAudit } from '../../db/schema/madison-tenancy';
import type { AuditDetail } from '../audit-log';
import { type MadisonStagedAdChange, parseConfirmedAdChange } from '../services/agent-client';

/**
 * The ad changes of a chat that a person confirmed, from the rows `ad_change.decided` of the audit log. A row says what came of the confirm
 * (`outcome`), and names the change and its old and new values as the server read them right before the confirm. It has no word of the chat.
 */

/**
 * What came of a confirm. `unknown`: Zernio still writes it, gave no clear answer, or wrote a part of it, so the ad account has the
 * result. `failed`: nothing of it is there.
 */
type ConfirmOutcome = 'pushed' | 'unknown' | 'failed';

const fieldsOf = (value: unknown) => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});

/** The ids that a failed create names in its details: the objects it made, unless `removed`. */
const MADE_IDS = ['campaignId', 'adGroupId', 'assetGroupId', 'adId', 'budgetResourceName'];

/** Whether the details of a failed write say that a part of it is on the ad network, or may be. */
function leftAPart({ details, creates }: { details: unknown; creates: boolean }): boolean {
  const { appliedFields, createdObjects, unconfirmedWrite, removed, ...rest } = fieldsOf(details);
  if (Array.isArray(appliedFields) && appliedFields.length > 0) return true;
  if (unconfirmedWrite) return true;
  if (Array.isArray(createdObjects) && createdObjects.some((object) => fieldsOf(object).cleanup === 'left_behind')) return true;
  // The details of an edit name the object that it is about.
  return creates && removed !== true && MADE_IDS.some((key) => Boolean(rest[key]));
}

/** `pushed` only for a success that Zernio stated. `change`: what the confirm was sent for, null when it was not sent or is not known. */
export function confirmOutcomeOf({
  status,
  body,
  change,
}: {
  status: number;
  body: unknown;
  change: { creates: boolean } | null;
}): ConfirmOutcome {
  if (status >= 200 && status < 300) return 'pushed';
  const { code, details, error } = fieldsOf(body);
  // Zernio lost track of the write, or some items of its list are written: the status is that of a refusal.
  if (code === 'change_outcome_unknown' || code === 'change_partly_applied' || status === 408) return 'unknown';
  if (leftAPart({ details, creates: change?.creates ?? false })) return 'unknown';
  if (status < 500 || code === 'platform_api_error') return 'failed';
  // The job of a long write ended with an error.
  if (status === 502 && fieldsOf(details).jobId !== undefined) return 'failed';
  // Refused before the confirm: another one runs, or the values of now could not be read. A page of a proxy has no such words.
  if (status === 503 && change === null && error) return 'failed';
  return 'unknown';
}

/**
 * The most that one row keeps: a text, all values together (as JSON), and how many values. A list of 1,000 keywords fits, and so does a
 * campaign with its ad sets and ads.
 */
const MAX_TEXT = 5_000;
const MAX_VALUES_SIZE = 100_000;
const MAX_VALUES = 1_000;
const MAX_NAME = 300;

/** Postgres takes no NUL and no half of a character in jsonb. */
const plainText = (text: string, max: number): string => {
  const cut = text.length > max ? `${text.slice(0, max)}…` : text;
  return cut.replace(/\0|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '');
};

function plainValue(value: unknown): unknown {
  if (typeof value === 'string') return plainText(value, MAX_TEXT);
  if (Array.isArray(value)) return value.map(plainValue);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [plainText(key, MAX_NAME), plainValue(inner)]));
}

const nameOrNull = (text: string | null): string | null => (text === null ? null : plainText(text, MAX_NAME));

/**
 * The value with its credentials masked: by the name of the value or of a part of it, and inside links. The texts of a list are read one by
 * one: two keywords, "reset password" and "windows 11", are no header with its value.
 */
function masked(name: string, value: unknown): unknown {
  if (typeof value !== 'object' || value === null || isCredentialName(name)) return fieldsOf(redactLogFields({ [name]: value }))[name];
  if (Array.isArray(value)) return value.map((item: unknown) => (Array.isArray(item) ? redactLogFields(item) : masked(name, item)));
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, masked(key, inner)]));
}

/** The name, the ids and the values of a change for its row, with credentials masked. `valuesLeftOut`: how many did not fit. */
export function confirmedChangeDetail(change: MadisonStagedAdChange): AuditDetail {
  const { type, platform, adAccountId, targetId, targetName, creates, createdAt, request } = change;
  const diff: unknown[] = [];
  let size = 0;
  for (const entry of change.diff.slice(0, MAX_VALUES)) {
    // The name of a value says whether it is a credential, so it is masked under its own name.
    const field = entry.field.split('.').at(-1) || 'value';
    const { before, after, added, removed } = Object.fromEntries(
      (['before', 'after', 'added', 'removed'] as const)
        .filter((key) => entry[key] !== undefined)
        .map((key) => [key, plainValue(masked(field, entry[key]))]),
    );
    const kept = {
      field: plainText(entry.field, MAX_NAME),
      before: before ?? null,
      after: after ?? null,
      beforeAvailable: entry.beforeAvailable,
      ...(Array.isArray(added) ? { added } : {}),
      ...(Array.isArray(removed) ? { removed } : {}),
    };
    const more = JSON.stringify(kept).length;
    // One that is too large leaves room for the others.
    if (size + more > MAX_VALUES_SIZE) continue;
    size += more;
    diff.push(kept);
  }
  return {
    change: {
      type: plainText(type, MAX_NAME),
      platform: plainText(platform, MAX_NAME),
      adAccountId: plainText(adAccountId, MAX_NAME),
      targetId: nameOrNull(targetId),
      targetName: nameOrNull(targetName),
      creates,
      createdAt: plainText(createdAt, MAX_NAME),
      ...(request
        ? {
            request: {
              operation: plainText(request.operation, MAX_NAME),
              method: plainText(request.method, MAX_NAME),
              path: plainText(request.path, MAX_NAME),
            },
          }
        : {}),
      diff,
      valuesLeftOut: change.diff.length - diff.length,
    },
  };
}

export interface PushedChangeRow {
  id: string;
  changeId: string;
  at: Date;
  /** The address of the person, or the internal id of the owner of an install (`whoIs`); null when the account is gone. */
  by: string | null;
  outcome: 'pushed' | 'unknown';
  /** Null on a row from before the values were kept. */
  change: MadisonStagedAdChange | null;
  valuesLeftOut: number;
}

/**
 * The confirmed changes of one chat, newest first, with one more than `limit` when there are more. A change is there once: its success, when
 * it has one. A row from before the outcome was kept has only the status, and a 502 of then can be a failure or no answer.
 */
export async function listPushedChanges(
  db: Pick<NodePgDatabase, 'select' | 'selectDistinctOn'>,
  { workspaceId, sessionId, limit, offset }: { workspaceId: string; sessionId: string; limit: number; offset: number },
): Promise<PushedChangeRow[]> {
  const { detail } = madisonAudit;
  // The rows of the other actions have other details, and Postgres may read this before the action.
  const status = sql`case when ${detail} ->> 'status' ~ '^[0-9]{3}$' then (${detail} ->> 'status')::int else 0 end`;
  // The status says it only for a row with no outcome: a discard, or one from before.
  const outcome = sql<string>`coalesce(${detail} ->> 'outcome', case when (${status}) between 200 and 299 then 'pushed'
    when (${status}) in (500, 502, 504) then 'unknown' else 'failed' end)`;
  const isDone = sql`(${outcome}) = 'pushed'`;
  const changeId = sql<string>`${detail} ->> 'changeId'`;
  // A decision that Zernio took says more than one with no clear answer: a discard that worked shows that the change was not confirmed.
  const decided = db
    .selectDistinctOn([changeId], {
      id: madisonAudit.id,
      changeId: changeId.as('change_id'),
      decision: sql<string>`${detail} ->> 'decision'`.as('decision'),
      outcome: outcome.as('outcome'),
      change: sql<unknown>`${detail} -> 'change'`.as('change'),
      actorUserId: madisonAudit.actorUserId,
      createdAt: madisonAudit.createdAt,
    })
    .from(madisonAudit)
    .where(
      and(
        eq(madisonAudit.workspaceId, workspaceId),
        eq(madisonAudit.action, 'ad_change.decided'),
        sql`${detail} ->> 'chatId' = ${sessionId}`,
        sql`${outcome} <> 'failed'`,
        // A discard with no clear answer says nothing about a confirm before it.
        sql`(${detail} ->> 'decision' = 'approve' or ${isDone})`,
      ),
    )
    .orderBy(changeId, desc(isDone), desc(madisonAudit.createdAt), desc(madisonAudit.id))
    .as('decided');
  const rows = await db
    .select({
      id: decided.id,
      changeId: decided.changeId,
      outcome: decided.outcome,
      change: decided.change,
      at: decided.createdAt,
      by: madisonAuthUsers.email,
    })
    .from(decided)
    .leftJoin(madisonAuthUsers, eq(madisonAuthUsers.id, decided.actorUserId))
    .where(eq(decided.decision, 'approve'))
    .orderBy(desc(decided.createdAt), desc(decided.id))
    .limit(limit + 1)
    .offset(offset);
  return rows.map(({ id, changeId: ofChange, outcome: result, change, at, by }) => {
    const { valuesLeftOut } = fieldsOf(change);
    return {
      id,
      changeId: ofChange,
      at,
      by,
      outcome: result === 'pushed' ? 'pushed' : 'unknown',
      change: change ? parseConfirmedAdChange({ ...fieldsOf(change), id: ofChange }) : null,
      valuesLeftOut: typeof valuesLeftOut === 'number' ? valuesLeftOut : 0,
    };
  });
}
