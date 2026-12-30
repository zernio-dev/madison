// The ad changes that a person confirmed with one click, in the workspace object: who may, with which Zernio connection, and the alarm that goes
// on with them. How they are sent is in apps/server/test/ad-change-batches.test.ts.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AdChangeState, CallState } from '../../../apps/server/src/ad-change-results.ts';
import type { ZernioSource } from '../../../packages/core/madison/workspace-chat-rpc.ts';
import { fakeSql, harness, RIGHTS, WS } from './fakes.ts';

const CHAT = 'chat-1';
const ids = Array.from({ length: 24 }, (_, at) => (at + 1).toString(16).padStart(24, '0'));
const click = (over: object = {}) => ({
  chatId: CHAT,
  userId: 'user-1',
  owner: true,
  changes: ids.map((changeId) => ({ changeId, seen: 'v1' })),
  ...over,
});
type Prepared = {
  batchId: string;
  accepted: { change: { id: string }; waits: boolean }[];
  refused: { changeId: string; status: number }[];
};

/** A workspace whose chat staged 24 pictures for one Meta ad account: 20 go in the first call, and 4 wait for them. */
function madison({ sql = fakeSql(), isSingle = false }: { sql?: ReturnType<typeof fakeSql>; isSingle?: boolean } = {}) {
  const state = {
    level: 'approve' as keyof typeof RIGHTS | null | 'unread',
    isActive: true,
    source: { zernioWorkspaceId: 'zw-1', since: '1970-01-01T00:00:00.000Z' } as ZernioSource,
    ended: new Map<string, AdChangeState>(),
    /** What happens while a single confirm waits for its turn. Null: no test decides one alone. */
    meanwhile: null as (() => unknown) | null,
    /** What happens while a single confirm is on its way. */
    whileSent: null as (() => unknown) | null,
  };
  const calls: string[][] = [];
  const asked: string[] = [];
  const h = harness({
    limiter: {
      allow: async () => ({ ok: true }),
      mayGoOn: async () => (state.isActive ? { ok: true } : { ok: false, message: 'Suspended.' }),
    },
    deps: {
      sql,
      rightsOf: async (workspaceId, who) => {
        asked.push(`${workspaceId} ${'userId' in who ? who.userId : who.email}`);
        if (state.level === 'unread') throw new Error('connection refused');
        return state.level && RIGHTS[state.level];
      },
      zernioAccess: async () => ({ secret: 'zr-key', source: state.source }),
      sameZernio: (a, b) => a.zernioWorkspaceId === b.zernioWorkspaceId,
      adChanges: () => ({
        listStaged: async () => ({ status: 200, body: { changes: [] } }),
        campaignsOf: async () => null,
        decide: async (changeId, _decision, _seen, refusal) => {
          if (!state.meanwhile) assert.fail('no single decision');
          await state.meanwhile();
          const refused = await refusal?.();
          if (refused) return refused;
          calls.push([changeId]);
          await state.whileSent?.();
          return { status: 200, body: { id: changeId, status: 'confirmed' } };
        },
        results: async (confirms) =>
          confirms.map(({ changeId }) => ({ changeId, ...(state.ended.get(changeId) ?? { state: 'in_progress' as const }) })),
        compare: async (all) =>
          all.map(({ changeId }) => ({
            changeId,
            change: {
              id: changeId,
              type: 'ad_create',
              platform: 'facebook',
              adAccountId: 'act_1',
              creates: true,
              diff: [{ field: 'imageUrl' }],
            },
          })),
        together: isSingle
          ? null
          : {
              confirm: async (sent) => {
                calls.push([...sent]);
                return { status: 202, body: { id: `job_all${calls.length}` } };
              },
              stateOf: async (jobId): Promise<CallState> => ({
                state: 'ended',
                error: null,
                rows: calls[Number(jobId.slice('job_all'.length)) - 1]!.map((id) => ({
                  id,
                  outcome: 'confirmed',
                  jobId: `job_${id}`,
                  error: {},
                })),
              }),
            },
      }),
    },
  });
  for (const id of ids) {
    sql.exec('INSERT OR IGNORE INTO ad_changes (chat_id, change_id, staged_at) VALUES (?, ?, ?)', CHAT, id, h.clock.now);
    sql.exec('INSERT OR IGNORE INTO ad_change_sources (change_id, zernio_workspace, since) VALUES (?, ?, ?)', id, 'zw-1', '');
  }
  const prepare = async (over: object = {}): Promise<Prepared> => {
    const answer = await h.workspace.prepareAdChanges(click(over));
    assert.ok('prepared' in answer, JSON.stringify(answer));
    return answer.prepared as Prepared;
  };
  /** The platform's alarm, for so many ms. */
  const goOn = async (ms: number) => {
    const until = h.clock.now + ms;
    await h.settle();
    while (h.alarms.length > 0 && h.alarms.at(-1)! <= until) {
      h.clock.now = Math.max(h.clock.now, h.alarms.at(-1)!);
      h.alarms.length = 0;
      await h.workspace.alarm();
      await h.settle();
    }
    h.clock.now = Math.max(h.clock.now, until);
  };
  const states = async (batchId: string) => {
    const { results } = await h.workspace.adChangeResults(ids.map((changeId) => ({ chatId: CHAT, changeId, batchId })));
    return (results as { state: string; reason?: string }[]).map((one) => one.state);
  };
  return { h, sql, state, calls, asked, prepare, goOn, states };
}
const SECOND = 1000;
const MINUTE = 60 * SECOND;

test('an owner confirms 24 ads with one click: the alarm sends the rest when the first ones have ended, with no page open', async () => {
  const { h, state, calls, asked, prepare, goOn, states } = madison();
  const { batchId, accepted, refused } = await prepare();
  assert.deepEqual(refused, []);
  assert.equal(accepted.filter(({ waits }) => waits).length, 4);
  await goOn(MINUTE);
  assert.equal(calls.length, 0, 'nothing is sent before the start');
  assert.equal(await h.workspace.startAdChanges('nothing'), false);
  assert.equal(await h.workspace.startAdChanges(batchId), true);
  await goOn(MINUTE);
  assert.deepEqual(calls, [ids.slice(0, 20)]);
  assert.deepEqual(new Set(await states(batchId)), new Set(['in_progress', 'waiting']));
  for (const id of ids.slice(0, 20)) state.ended.set(id, { state: 'done' });
  await goOn(2 * MINUTE);
  assert.deepEqual(calls, [ids.slice(0, 20), ids.slice(20)]);
  assert.deepEqual([...new Set(asked)], [`${WS} user-1`], 'who confirmed is asked for before each call');
  assert.equal(asked.length, 5, 'at the click, and again when the values were read, which takes its time');
  for (const id of ids) state.ended.set(id, { state: 'done' });
  assert.deepEqual([...new Set(await states(batchId))], ['done']);
  await goOn(MINUTE);
  assert.deepEqual(h.alarms, [], 'an idle object sleeps');
});

test('the object is put away while ads wait: the next one goes on, and sends nothing twice', async () => {
  const { sql, calls, prepare, goOn, h } = madison();
  const { batchId } = await prepare();
  await h.workspace.startAdChanges(batchId);
  await goOn(10 * SECOND);
  assert.equal(calls.length, 1);
  const after = madison({ sql });
  for (const id of ids.slice(0, 20)) after.state.ended.set(id, { state: 'done' });
  after.h.clock.now = h.clock.now;
  after.h.alarms.push(h.clock.now + 20 * SECOND);
  await after.goOn(2 * MINUTE);
  assert.deepEqual(after.calls, [ids.slice(20)]);
});

test('only an owner confirms, in an active workspace, only changes of the chat, and with the Zernio workspace of now', async () => {
  const { h, state, prepare } = madison();
  const refusalOf = async (over: object) => {
    const answer = await h.workspace.prepareAdChanges(click(over));
    return 'refusal' in answer ? answer.refusal.status : null;
  };
  assert.equal(await refusalOf({ owner: false }), 403);
  assert.equal(await refusalOf({ userId: '' }), 403);
  assert.equal(await refusalOf({ changes: [{ changeId: '../x', seen: 'v1' }] }), 400);
  state.isActive = false;
  assert.equal(await refusalOf({}), 403);
  state.isActive = true;
  assert.deepEqual([...new Set((await prepare({ chatId: 'chat-2' })).refused.map(({ status }) => status))], [404]);
  state.source = { zernioWorkspaceId: 'zw-2', since: '' };
  assert.deepEqual([...new Set((await prepare()).refused.map(({ status }) => status))], [409]);
});

test('before a later call: the person may not approve any more, or Zernio is another workspace, so the rest is staged again', async () => {
  const changes: [string, (state: ReturnType<typeof madison>['state']) => void, RegExp][] = [
    ['chat only', (state) => void (state.level = 'chat'), /may not approve ad changes any more/],
    ['view only', (state) => void (state.level = 'view'), /may not approve ad changes any more/],
    ['left', (state) => void (state.level = null), /may not approve ad changes any more/],
    ['another Zernio', (state) => void (state.source = { zernioWorkspaceId: 'zw-2', since: '' }), /Zernio was connected again/],
    ['suspended', (state) => void (state.isActive = false), /Suspended/],
  ];
  for (const [name, change, reason] of changes) {
    const { h, state, calls, prepare, goOn } = madison();
    const { batchId } = await prepare();
    await h.workspace.startAdChanges(batchId);
    await goOn(10 * SECOND);
    for (const id of ids.slice(0, 20)) state.ended.set(id, { state: 'done' });
    // Read while the connection of the click is still there.
    await h.workspace.adChangeResults(ids.map((changeId) => ({ chatId: CHAT, changeId, batchId })));
    change(state);
    await goOn(5 * MINUTE);
    assert.equal(calls.length, 1, name);
    const { results } = await h.workspace.adChangeResults([{ chatId: CHAT, changeId: ids[23]!, batchId }]);
    const [last] = results as { state: string; reason: string }[];
    assert.equal(last?.state, 'not_sent', name);
    assert.match(last.reason, reason);
  }
});

test('a chat is deleted for good while Zernio makes its ads: another chat waits for the end of those ads, and no longer', async () => {
  const { h, sql, state, calls, prepare, goOn } = madison();
  const { batchId } = await prepare({ changes: click().changes.slice(0, 20) });
  await h.workspace.startAdChanges(batchId);
  await goOn(10 * SECOND);
  await h.workspace.purgeChat(CHAT);
  assert.equal(sql.exec('SELECT 1 FROM ad_changes WHERE chat_id = ?', CHAT).toArray().length, 0);
  for (const id of ids.slice(20)) {
    sql.exec('INSERT INTO ad_changes (chat_id, change_id, staged_at) VALUES (?, ?, ?)', 'chat-2', id, h.clock.now);
    sql.exec('INSERT INTO ad_change_sources (change_id, zernio_workspace, since) VALUES (?, ?, ?)', id, 'zw-1', '');
  }
  const next = await prepare({ chatId: 'chat-2', changes: click().changes.slice(20) });
  await h.workspace.startAdChanges(next.batchId);
  await goOn(5 * MINUTE);
  assert.equal(calls.length, 1, 'the ad account still makes the ads of the first chat');
  for (const id of ids.slice(0, 20)) state.ended.set(id, { state: 'done' });
  await goOn(MINUTE);
  assert.deepEqual(calls, [ids.slice(0, 20), ids.slice(20)]);
});

test('a chat is deleted for good with a call that waits: nothing more of it is sent', async () => {
  const { h, calls, state, prepare, goOn } = madison();
  const { batchId } = await prepare();
  await h.workspace.startAdChanges(batchId);
  await goOn(10 * SECOND);
  await h.workspace.purgeChat(CHAT);
  for (const id of ids.slice(0, 20)) state.ended.set(id, { state: 'done' });
  await goOn(10 * MINUTE);
  assert.equal(calls.length, 1);
});

test('nobody can say now if the person may approve: nothing is sent until somebody can', async () => {
  const { h, state, calls, prepare, goOn } = madison();
  const { batchId } = await prepare();
  state.level = 'unread';
  const again = await h.workspace.prepareAdChanges(click());
  assert.equal('refusal' in again && again.refusal.status, 503, 'nor is a new click taken');
  await h.workspace.startAdChanges(batchId);
  await goOn(MINUTE);
  assert.equal(calls.length, 0);
  state.level = 'approve';
  await goOn(5 * MINUTE);
  assert.equal(calls.length, 1);
});

test('Stop takes back what is not sent, and a change on its way is not decided a second time', async () => {
  const { h, calls, prepare, goOn, state } = madison();
  const { batchId } = await prepare();
  await h.workspace.startAdChanges(batchId);
  await goOn(10 * SECOND);
  const waiting = { chatId: CHAT, changeId: ids[22]!, decision: 'approve' as const, owner: true, seen: 'v1' };
  const second = await h.workspace.decideAdChange(waiting);
  assert.deepEqual([second.status, second.asked], [409, false]);
  assert.equal((await h.workspace.decideAdChange({ ...waiting, decision: 'reject' })).status, 409);
  const confirms = ids.map((changeId) => ({ chatId: CHAT, changeId, batchId }));
  assert.deepEqual(h.workspace.stopAdChanges(confirms.map((one) => ({ ...one, chatId: 'chat-2' }))), [], 'only from its own chat');
  assert.deepEqual(h.workspace.stopAdChanges(confirms), ids.slice(20));
  for (const id of ids) state.ended.set(id, { state: 'done' });
  await goOn(5 * MINUTE);
  assert.equal(calls.length, 1);
});

test('a person who may approve confirms; a person who may only chat or view does not, whatever the app says', async () => {
  const { h, state } = madison();
  const one = { chatId: CHAT, changeId: ids[0]!, decision: 'reject' as const, owner: true, userId: 'user-2', seen: 'v1' };
  for (const [level, status] of [
    ['chat', 403],
    ['view', 403],
    [null, 403],
    ['unread', 503],
    // The last one: from here the changes are on their way.
    ['approve', null],
  ] as const) {
    state.level = level;
    const answer = await h.workspace.prepareAdChanges(click({ userId: 'user-2' }));
    assert.equal('refusal' in answer ? answer.refusal.status : null, status, `${level}: several`);
    if (status === null) continue;
    const reply = await h.workspace.decideAdChange(one);
    assert.deepEqual([reply.status, reply.asked], [status, false], `${level}: one`);
  }
});

test('a confirm that waited for another one asks again before it goes out: the level, and if the change is on its way', async () => {
  const { h, state, calls, prepare } = madison();
  const one = { chatId: CHAT, changeId: ids[0]!, decision: 'approve' as const, owner: true, userId: 'user-2', seen: 'v1' };
  state.meanwhile = () => (state.level = 'chat');
  const lowered = await h.workspace.decideAdChange(one);
  assert.deepEqual([lowered.status, lowered.asked], [403, false]);
  state.level = 'approve';
  state.meanwhile = () => (state.isActive = false);
  const suspended = await h.workspace.decideAdChange(one);
  assert.deepEqual([suspended.status, suspended.asked], [403, false]);
  state.isActive = true;
  state.meanwhile = async () => h.workspace.startAdChanges((await prepare()).batchId);
  const taken = await h.workspace.decideAdChange(one);
  assert.deepEqual([taken.status, taken.asked], [409, false]);
  assert.deepEqual(
    calls.filter((ids) => ids.length === 1),
    [],
  );
  const other = madison();
  other.state.meanwhile = () => {};
  assert.equal((await other.h.workspace.decideAdChange(one)).status, 200);
  assert.deepEqual(other.calls, [[ids[0]]]);
});

test('a click on several changes does not take the one whose confirm is on its way', async () => {
  const { h, state, calls, prepare } = madison();
  let during = null as Prepared | null;
  state.meanwhile = () => {};
  state.whileSent = async () => {
    // A second confirm of it that gives up its wait leaves the first one marked.
    state.level = 'chat';
    assert.equal((await h.workspace.decideAdChange(one)).status, 403);
    state.level = 'approve';
    state.meanwhile = () => Promise.reject(new Error('too long'));
    assert.equal((await h.workspace.decideAdChange(one)).status, 502);
    during = await prepare();
  };
  const one = { chatId: CHAT, changeId: ids[0]!, decision: 'approve' as const, owner: true, userId: 'user-2', seen: 'v1' };
  assert.equal((await h.workspace.decideAdChange(one)).status, 200);
  assert.deepEqual(
    during?.refused.map(({ changeId, status }) => [changeId, status]),
    [[ids[0], 409]],
  );
  assert.equal(during?.accepted.length, ids.length - 1);
  assert.deepEqual(calls, [[ids[0]]]);
});

test('two people confirm the same changes at the same time: each change goes to Zernio once', async () => {
  const { h, calls, prepare, goOn, state } = madison();
  const mine = await prepare();
  const theirs = await prepare({ userId: 'user-2' });
  await Promise.all([h.workspace.startAdChanges(mine.batchId), h.workspace.startAdChanges(theirs.batchId)]);
  await goOn(MINUTE);
  for (const id of ids) state.ended.set(id, { state: 'done' });
  await goOn(5 * MINUTE);
  assert.deepEqual(calls.flat().sort(), ids);
});

test('a Zernio that takes one change at a time says so', async () => {
  const { h } = madison({ isSingle: true });
  assert.deepEqual(await h.workspace.prepareAdChanges(click()), { prepared: { oneByOne: true } });
});
