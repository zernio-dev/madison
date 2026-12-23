/**
 * Madison's reads of Zernio's ad objects, by the names Zernio gives them, through whichever `ZernioReads`
 * this runtime registered.
 */
import { hasZernioReads, zernioReads, type PlaceableAdChange, type PlacedAdChange } from './zernio-reads';

export {
  setZernioReads,
  zernioReads,
  type AdChangeLevel,
  type AdChangeParent,
  type PlaceableAdChange,
  type PlacedAdChange,
  type ZernioReads,
} from './zernio-reads';

/** They only label ad groups: with no Zernio key the pages show the ids, as they do when Zernio does not answer. */
export const listAdSetNames = async (query: {
  accountId: string;
  platformAdAccountId: string;
  platformAdSetIds: string[];
}): Promise<Map<string, string>> => (hasZernioReads() ? zernioReads().listAdSetNames(query) : new Map());

export const placeAdChanges = async <Change extends PlaceableAdChange>(changes: Change[]): Promise<PlacedAdChange<Change>[]> =>
  zernioReads().placeAdChanges(changes);
