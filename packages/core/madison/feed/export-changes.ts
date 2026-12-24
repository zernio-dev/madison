import { stringifyCsvRecords } from '@madison/core/csv';
import { getDb } from '@madison/core/db';
import { MADISON_PLATFORM_NAMES, madisonTimeZoneOf } from '../config';
import { sentenceEnum } from '../format';
import { listEvents } from '../repositories/events.repository';
import { accountDateTime } from '../schedule';
import type { MadisonChangesExportQuery } from '../schemas';
import type { ChangedField, ChangeItem } from '../types';
import { changeFilters, describeChanges, type KnownNames } from './list-changes';

const EVENTS_PER_READ = 1000;
/** Excel reads a CSV as UTF-8 only when it opens with a byte order mark; without it `€` and accents turn to mojibake. */
const BYTE_ORDER_MARK = '\uFEFF';

function fieldLine({ label, from, to }: ChangedField): string {
  if (from !== null && to !== null) return `${label}: ${from} → ${to}`;
  return to !== null ? `${label}: ${to}` : `${label}: ${from} (removed)`;
}

function toRecord({ change, timeZone }: { change: ChangeItem; timeZone: string }): string[] {
  return [
    accountDateTime({ now: new Date(change.at), timeZone }),
    change.actor ?? '',
    change.campaign ?? '',
    change.adGroup ?? '',
    change.text,
    [...change.fields.map(fieldLine), ...change.notes].join('\n'),
    sentenceEnum(change.operation),
    change.resourceType ? sentenceEnum(change.resourceType) : '',
    change.client ? sentenceEnum(change.client) : '',
    change.origin === 'platform' ? MADISON_PLATFORM_NAMES[change.platform] : change.origin === 'automation' ? 'Automation' : 'Staff',
    change.movesSpend ? 'yes' : 'no',
  ];
}

/** Every account change behind the filters of the Changes tab, newest first, as a CSV a spreadsheet opens. */
export async function exportChanges(query: MadisonChangesExportQuery & { workspaceId: string; now?: Date }): Promise<string> {
  const db = getDb();
  const filter = changeFilters(query).picked;
  // The clock of the person who looks, as on the page; the header names it.
  const timeZone = query.timeZone ?? madisonTimeZoneOf(query.platform);
  const header = [
    `Date & time (${timeZone})`,
    'User',
    'Campaign',
    'Ad group',
    'Change',
    'Details',
    'Action',
    'Object',
    'Tool',
    'Made by',
    'Budget or bidding',
  ];
  const lines = (records: string[][]) => stringifyCsvRecords(records, { guardFormulas: true });
  const names: KnownNames = new Map();
  let csv = BYTE_ORDER_MARK + lines([header]);
  // Only the lines stay in memory: the changes of one read are gone when the next ones come. Each read goes on after the last change of
  // the one before it: a change that a check adds in between would move the rest by one, and a line would be in the file twice.
  let after: { at: Date; id: string } | undefined;
  for (;;) {
    const events = await listEvents(db, { ...filter, limit: EVENTS_PER_READ, after });
    if (events.length === 0) return csv;
    const changes = await describeChanges(db, { workspaceId: query.workspaceId, events, names });
    csv += lines(changes.map((change) => toRecord({ change, timeZone })));
    if (events.length < EVENTS_PER_READ) return csv;
    const { at, id } = events.at(-1)!;
    after = { at, id };
  }
}
