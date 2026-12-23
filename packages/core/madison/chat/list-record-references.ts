import { MADISON_PLATFORM_NAMES, madisonTimeZoneOf, type MadisonPlatform } from '../config';
import { listChanges } from '../feed/list-changes';
import { listProblems } from '../feed/list-problems';
import { listStream } from '../feed/list-stream';
import type { StreamEntry } from '../types';
import type { ChatCatalog } from './contract';
import { RECORD_KINDS, recordRef, reportReferenceTitle, type RecordKind } from './record-references';

type RecordReference = ChatCatalog['references'][number];

const PER_GROUP = 15;
const WINDOW_DAYS = 30;
/** `listStream` builds its whole window whatever the page asked for, so one page this long costs what a short one does and no kind is cut off by another. */
const WHOLE_STREAM = 1000;

function describeRecord({
  kind,
  id,
  title,
  platform,
  at,
}: {
  kind: RecordKind;
  id: string;
  title: string;
  platform: MadisonPlatform;
  at: string;
}): RecordReference {
  return {
    ref: recordRef({ kind, id }),
    kind,
    title,
    description: MADISON_PLATFORM_NAMES[platform],
    at,
    timeZone: madisonTimeZoneOf(platform),
    group: RECORD_KINDS[kind].group,
    mediaType: null,
  };
}

function describeStreamEntry({ entry, timeZone }: { entry: StreamEntry; timeZone: string }): RecordReference {
  if (entry.type === 'item') {
    return describeRecord({
      kind: entry.kind,
      id: entry.id,
      title: entry.item.title,
      platform: entry.item.platform,
      at: entry.at,
    });
  }
  const { report, builtAt, platform } = entry.entry;
  return describeRecord({
    kind: 'report',
    id: entry.id,
    title: reportReferenceTitle({ kind: report.kind, builtAt, timeZone }),
    platform,
    at: builtAt,
  });
}

function firstOfEachGroup(references: RecordReference[]): RecordReference[] {
  const listed = new Map<string, number>();
  return references.filter(({ group }) => {
    const before = listed.get(group) ?? 0;
    listed.set(group, before + 1);
    return before < PER_GROUP;
  });
}

/**
 * What Madison published or recorded lately on every account, as `@` references: the newest of each group, except signals, which
 * come most urgent first as on their tab. Keyword audit items are left out: a week holds hundreds, and each is cited from its own row.
 */
export async function listRecordReferences({
  workspaceId,
  now = new Date(),
}: {
  workspaceId: string;
  now?: Date;
}): Promise<RecordReference[]> {
  const timeZone = madisonTimeZoneOf();
  const window = { workspaceId, days: WINDOW_DAYS, skip: 0, now };
  const [stream, problems, changes] = await Promise.all([
    listStream({ ...window, limit: WHOLE_STREAM }),
    listProblems({ ...window, limit: PER_GROUP }),
    listChanges({ ...window, limit: PER_GROUP }),
  ]);
  return [
    ...firstOfEachGroup(stream.items.map((entry) => describeStreamEntry({ entry, timeZone }))),
    ...problems.items.map((problem) =>
      describeRecord({
        kind: 'signal',
        id: problem.id,
        title: problem.headline,
        platform: problem.platform,
        at: problem.firstSeenAt,
      }),
    ),
    ...changes.items.map((change) =>
      describeRecord({ kind: 'change', id: change.id, title: change.text, platform: change.platform, at: change.at }),
    ),
  ];
}
