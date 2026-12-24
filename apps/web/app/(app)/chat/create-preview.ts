import { keywordSyntax, type ChangeField } from '@/components/ads/changes/change-fields';
import type { StagedAdChange } from './ad-change-tree';
import { OWN_STATUS } from './start-status';
import { objectWord } from './staged-change-view';

/** One line of the card: what staff check first on a new object. */
export interface PreviewRow {
  label: string;
  /** One line of text, or the whole field when one line does not say all of it. */
  value: string | ChangeField;
}

export interface CreatePreview {
  /** "Campaign", "Ad set", "Ad". */
  word: string;
  name: string;
  /** "In Prospecting": the existing parent it goes in, when known. */
  where: string | null;
  rows: PreviewRow[];
  /** Every other value, shown below the card on request. */
  rest: ChangeField[];
}

/** The rows of the card, in this order, each from the first of its fields the change has. */
const ROWS: { label: string; keys: string[] }[] = [
  { label: 'Type', keys: ['campaignType'] },
  { label: 'Goal', keys: ['objective', 'goal', 'optimizationGoal'] },
  { label: 'Budget', keys: ['budgetAmount', 'budget.amount'] },
  { label: 'Status', keys: [] },
  { label: 'Bidding', keys: ['bidStrategy'] },
  { label: 'Locations', keys: ['countries', 'targeting.countries', 'locations', 'targeting.locations', 'geoLocations'] },
  { label: 'Languages', keys: ['languages', 'targeting.languages'] },
  { label: 'Interests', keys: ['interests', 'targeting.interests'] },
  { label: 'Keywords', keys: ['keywords'] },
  { label: 'Headline', keys: ['headline', 'creative.headline'] },
  { label: 'Text', keys: ['body', 'creative.body', 'primaryText'] },
];

export const isStatus = (key: string) => /(^|\.)(status|campaignStatus|adSetStatus|adStatus|statusOption)$/.test(key);
/** Ages are two fields; the card shows them as one range. */
const AGE_KEYS = ['targeting.ageMin', 'targeting.ageMax', 'ageMin', 'ageMax'];

/** A list of up to this many entries fits on one line. */
const LINE_ITEMS = 4;

/** A field in one line when the line says all of it: a value as it is, a short list of plain entries. Any other field stays whole. */
function valueOf(field: ChangeField): string | ChangeField {
  if (field.kind === 'value') return field.after;
  if (field.warning || field.items.length > LINE_ITEMS) return field;
  if (field.kind === 'list' && field.items.some(({ detail }) => detail)) return field;
  const items = field.kind === 'keywords' ? field.items.map(keywordSyntax) : field.items.map(({ text }) => text);
  return items.join(', ') || 'None';
}

function ageOf(fields: ChangeField[]): { row: PreviewRow; keys: string[] } | null {
  const ages = fields.filter((field) => field.kind === 'value').filter(({ key }) => AGE_KEYS.includes(key));
  const min = ages.find(({ key }) => key.endsWith('ageMin'));
  const max = ages.find(({ key }) => key.endsWith('ageMax'));
  const used = [min, max].filter((age) => age !== undefined);
  if (used.length === 0) return null;
  return { row: { label: 'Ages', value: `${min?.after ?? 'any'} to ${max?.after ?? 'any'}` }, keys: used.map(({ key }) => key) };
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * A new campaign, ad set or ad as a card: its name and type, then its budget, status, targeting and text, read from the
 * values the change sets. A row the change does not set is left out; the fields hold the status that the object starts
 * with when the change sets none (startStatusOf). Null for any change that does not create an object at a level.
 */
export function createPreviewOf({ change, fields }: { change: StagedAdChange; fields: ChangeField[] }): CreatePreview | null {
  const word = objectWord(change);
  if (!change.creates || !word || change.unread) return null;
  const used = new Set<string>();
  const rows: PreviewRow[] = [];
  for (const { label, keys } of ROWS) {
    const isRowOfStatus = label === 'Status';
    const own = isRowOfStatus ? OWN_STATUS[change.level ?? 'other'] : keys;
    const field = fields.find((one) => own.includes(one.key));
    if (field) {
      used.add(field.key);
      rows.push({ label, value: valueOf(field) });
    }
    if (isRowOfStatus)
      for (const other of fields.filter(({ key }) => isStatus(key) && !used.has(key))) {
        used.add(other.key);
        rows.push({ label: other.label, value: valueOf(other) });
      }
    if (label === 'Locations') {
      const age = ageOf(fields);
      if (age) {
        rows.push(age.row);
        for (const key of age.keys) used.add(key);
      }
    }
  }
  const named = fields.filter((field) => field.kind === 'value').find(({ key }) => key === 'name');
  const name = change.targetName ?? named?.after ?? `New ${word}`;
  // A request can hold another name than the one that Zernio gives: then both show.
  if (named) used.add('name');
  if (named && named.after.trim() !== name.trim()) rows.unshift({ label: 'Name in the request', value: named.after });
  const parent = change.level === 'ad' ? change.adGroup : change.level === 'ad_group' ? change.campaign : null;
  const where = parent?.name && parent.status !== 'new' ? `In ${parent.name}` : null;
  return { word: capitalize(word), name, where, rows, rest: fields.filter(({ key }) => !used.has(key)) };
}
