import { getHierarchyLabel } from '@/libs/ads/config';
import type { AdChangeDiffEntry, AdChangeType, StagedChangeSummary } from '@/components/ads/changes/types';

type ChangeLevel = 1 | 2 | 3;

const CHANGE_KINDS: Record<Exclude<AdChangeType, 'operation'>, { verb: string; level: ChangeLevel; suffix?: string }> = {
  campaign_status: { verb: 'Change', level: 1, suffix: 'status' },
  ad_set_status: { verb: 'Change', level: 2, suffix: 'status' },
  ad_status: { verb: 'Change', level: 3, suffix: 'status' },
  campaign_update: { verb: 'Update', level: 1 },
  ad_set_update: { verb: 'Update', level: 2 },
  ad_update: { verb: 'Update', level: 3 },
  campaign_targeting: { verb: 'Update', level: 1, suffix: 'targeting' },
  campaign_create: { verb: 'Create', level: 1 },
  ad_set_create: { verb: 'Create', level: 2 },
  ad_create: { verb: 'Create', level: 3 },
};

const STATUS_VERBS: Record<string, string> = { paused: 'Pause', active: 'Resume' };

type LabelledChange = Pick<StagedChangeSummary, 'type' | 'platform' | 'request'>;
type TypedChange = LabelledChange & { type: Exclude<AdChangeType, 'operation'> };

const isTyped = (change: LabelledChange): change is TypedChange => change.type !== 'operation';

const levelName = ({ type, platform }: TypedChange) =>
  getHierarchyLabel(platform, CHANGE_KINDS[type].level).toLowerCase();

// Names the operationId keeps as one word or in a casing of its own.
const OPERATION_WORDS: Record<string, string> = { ctwa: 'click-to-WhatsApp', google: 'Google', rf: 'reach and frequency' };

// Zernio calls every object by one name in its operations; the label takes the word of the network, as a typed change does.
const OBJECT_WORDS = /\bad (?:set|group)\b|\b(?:ad )?campaign\b/g;

/** "addAdKeywords" reads "Add ad keywords": a write staged as its request is named by its operation. "deleteAdSet" reads "Delete ad group" on Google. */
function operationLabel({ operation, platform }: { operation: string; platform: string }): string {
  const words = operation.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(' ').map((word) => OPERATION_WORDS[word] ?? word);
  const [first = '', ...rest] = words;
  return [first.charAt(0).toUpperCase() + first.slice(1), ...rest]
    .join(' ')
    .replace(OBJECT_WORDS, (word) => getHierarchyLabel(platform, word.endsWith('campaign') ? 1 : 2).toLowerCase());
}

/** "Update ad set", "Create campaign": what the list can say from the change's type alone. */
export function changeLabel(change: LabelledChange): string {
  if (!isTyped(change)) return change.request ? operationLabel({ operation: change.request.operation, platform: change.platform }) : 'Change';
  const { verb, suffix } = CHANGE_KINDS[change.type];
  return [verb, levelName(change), suffix].filter(Boolean).join(' ');
}

/** With the diff at hand a status change names what it does: "Pause campaign". */
export function changeTitle({ change, diff }: { change: LabelledChange; diff?: AdChangeDiffEntry[] }): string {
  if (!isTyped(change)) return changeLabel(change);
  const status = diff?.find((entry) => entry.field === 'status')?.after;
  const verb = CHANGE_KINDS[change.type].suffix === 'status' && typeof status === 'string' ? STATUS_VERBS[status] : undefined;
  return verb ? `${verb} ${levelName(change)}` : changeLabel(change);
}

/** The API refuses to stage again a failed create (it may have made its objects) and a change whose end nobody knows. */
export function canStageAgain({ creates, error }: Pick<StagedChangeSummary, 'creates' | 'error'>): boolean {
  return !creates && error?.code !== 'change_outcome_unknown';
}
