import type { Page } from '@playwright/test';

import { newAd } from './long-chat';

type Outcome = 'pushed' | 'waiting' | 'in_progress' | 'failed' | 'unknown';
type Ad = ReturnType<typeof newAd>;

/**
 * Made-up answers of Madison's routes for ads that Zernio writes one after the other. Every confirm is taken as a write that runs until `end`.
 * `atOnce`: so many go to Zernio with one call, and Madison holds the others. No Zernio and no ad account is asked.
 */
export async function adWriter(page: Page, session: string, names: string[], { atOnce = names.length } = {}) {
  let staged: Ad[] = names.map((name, index) => newAd(index + 1, name));
  let confirmed: { ad: Ad; outcome: Outcome; reason: string | null }[] = [];
  /** The ids of the changes that a confirm was taken for, in their order. */
  const taken: string[] = [];
  let asked = 0;
  const idOf = (name: string) => newAd(names.indexOf(name) + 1, name).id;
  const end = (name: string, outcome: Outcome, reason: string | null = null) => {
    const found = [...staged, ...confirmed.map(({ ad }) => ad)].find(({ id }) => id === idOf(name))!;
    staged = staged.filter(({ id }) => id !== found.id);
    confirmed = [{ ad: found, outcome, reason }, ...confirmed.filter(({ ad }) => ad.id !== found.id)];
  };
  const rowOf = ({ ad, outcome, reason }: (typeof confirmed)[number]) => ({
    id: `row-${ad.id}`,
    changeId: ad.id,
    at: '2026-10-11T09:30:00.000Z',
    by: 'mia@example.com',
    outcome,
    reason,
    change: ad,
    valuesLeftOut: 0,
    currency: 'USD',
  });
  const chat = `**/api/chat/sessions/${session}`;
  await page.route(`${chat}/ad-changes`, (route) => route.fulfill({ json: { changes: staged, canDecide: true } }));
  await page.route(`${chat}/pushed-changes?*`, (route) => {
    const rows = (isPushed: boolean) => confirmed.filter(({ outcome }) => (outcome === 'pushed') === isPushed).map(rowOf);
    return route.fulfill({ json: { changes: rows(true), open: rows(false), more: false } });
  });
  const take = (id: string, outcome: Outcome) => {
    taken.push(id);
    end(staged.find((ad) => ad.id === id)!.targetName, outcome);
  };
  await page.route('**/api/ad-changes/*', (route) => {
    asked += 1;
    take(new URL(route.request().url()).pathname.split('/').at(-1)!, 'in_progress');
    return route.fulfill({ status: 202, json: { inProgress: true } });
  });
  await page.route('**/api/ad-changes/confirmations', (route) => {
    asked += 1;
    const ids = (route.request().postDataJSON() as { changes: { changeId: string }[] }).changes.map(({ changeId }) => changeId);
    for (const [at, id] of ids.entries()) take(id, at < atOnce ? 'in_progress' : 'waiting');
    return route.fulfill({ status: 202, json: { sent: ids, refused: [] } });
  });
  await page.route('**/api/ad-changes/stop', (route) => {
    const held = confirmed.filter(({ outcome }) => outcome === 'waiting').map(({ ad }) => ad);
    confirmed = confirmed.filter(({ outcome }) => outcome !== 'waiting');
    staged = [...staged, ...held];
    return route.fulfill({ json: { stopped: held.map(({ id }) => id) } });
  });
  await page.route('**/api/ad-changes/*/dismiss', (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2)!;
    confirmed = confirmed.filter(({ ad }) => ad.id !== id);
    return route.fulfill({ json: { ok: true } });
  });
  return { end, taken: () => taken.map((id) => names[Number(id.replaceAll('a', '')) - 1]), asked: () => asked };
}
