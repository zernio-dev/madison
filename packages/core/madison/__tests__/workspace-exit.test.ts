import { AsyncLocalStorage } from 'node:async_hooks';
import { getTableName, is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';
import { logger } from '@madison/core/logger';
import * as db from '../../db';
import { AUDIT_ACTIONS, recordAudit } from '../audit-log';
import { deleteWorkspace, KEPT_TABLES } from '../workspace-exit/delete';
import { exportWorkspace } from '../workspace-exit/export';
import { registerWorkspaceStores, type WorkspaceBrain, workspaceStores } from '../workspace-exit/stores';
import { EXPORT_REDACTED, WORKSPACE_TABLES, workspaceColumnOf } from '../workspace-exit/tables';
import { readZip } from '../brain/store/__tests__/read-zip';

/** The read of the workspace's Zernio login (zernio-login/hosted-login.ts `readLoginToEnd`), which these tests have none of. */
const takeLogin = async () => async () => true;

const allTables = Object.values(db as Record<string, unknown>).filter((value): value is PgTable => is(value, PgTable));

describe('the tables of a workspace export and delete', () => {
  it('are every table with a workspace_id column, once each, but the workspace row itself', () => {
    const withWorkspace = allTables
      .filter((table) => workspaceColumnOf(table) !== null)
      .map(getTableName)
      .sort();
    const listed = WORKSPACE_TABLES.map(getTableName);
    // A new table with workspace_id fails here until it is added to WORKSPACE_TABLES, in its place of the delete order.
    expect([...listed].sort()).toEqual(withWorkspace);
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed).not.toContain('madison_workspaces');
    expect(workspaceColumnOf(db.madisonWorkspaces)).toBeNull();
  });

  it('come before every table they point at, so the delete removes the rows that point first', () => {
    const order = WORKSPACE_TABLES.map(getTableName);
    for (const table of WORKSPACE_TABLES)
      for (const key of getTableConfig(table).foreignKeys) {
        const target = getTableName(key.reference().foreignTable);
        if (order.includes(target))
          expect({
            table: getTableName(table),
            before: target,
            ok: order.indexOf(getTableName(table)) < order.indexOf(target),
          }).toMatchObject({ ok: true });
      }
  });

  it('leave out only columns that exist', () => {
    for (const [name, columns] of Object.entries(EXPORT_REDACTED)) {
      const table = allTables.find((candidate) => getTableName(candidate) === name)!;
      expect(table).toBeDefined();
      const names = getTableConfig(table).columns.map((column) => column.name);
      for (const column of columns) expect(names).toContain(column);
    }
  });
});

/** The files of an export by path, as text. */
async function unzip(body: ReadableStream<Uint8Array>): Promise<Record<string, string>> {
  const files = await readZip(new Uint8Array(await new Response(body).arrayBuffer()));
  return Object.fromEntries(
    await Promise.all(files.map(async (file) => [file.path, new TextDecoder().decode(await file.read())] as const)),
  );
}

describe('the audit row', () => {
  it('is written with its action, its person and its facts', async () => {
    const values = vi.fn(async () => undefined);
    const insert = vi.fn(() => ({ values }));
    await recordAudit({ insert } as never, {
      workspaceId: 'acme',
      action: 'key.changed',
      actorUserId: 'u1',
      detail: { name: 'zernio-api-key' },
    });
    expect(insert).toHaveBeenCalledWith(db.madisonAudit);
    expect(values).toHaveBeenCalledWith({
      workspaceId: 'acme',
      action: 'key.changed',
      actorUserId: 'u1',
      detail: { name: 'zernio-api-key' },
    });
  });

  it('refuses an action that is not on the list', async () => {
    const insert = vi.fn();
    await expect(recordAudit({ insert } as never, { workspaceId: 'acme', action: 'made.up' as never, actorUserId: null })).rejects.toThrow(
      /unknown action/,
    );
    expect(insert).not.toHaveBeenCalled();
    expect(AUDIT_ACTIONS).toContain('limits.suspended');
  });
});

describe('the stores of a hosted workspace', () => {
  it('count only when both are registered', () => {
    const brain = { exportFiles: vi.fn(), hasFiles: vi.fn(), deleteAll: vi.fn() };
    registerWorkspaceStores({ brain });
    expect(workspaceStores()).toBeNull();
    const state = { chatEvents: vi.fn(), destroy: vi.fn() };
    registerWorkspaceStores({ state });
    expect(workspaceStores()).toEqual({ brain, state });
  });
});

/** A database that answers each select with no rows, the owner check with the role `role`, and the audit log with `audit`, newest first. */
function fakeDb({
  role,
  audit = [],
  chats = [],
  exporting = false,
  rows = false,
}: {
  role: string | null;
  audit?: string[];
  chats?: string[];
  exporting?: boolean;
  /** Every table has one row, for an export. */
  rows?: boolean;
}) {
  const calls: string[] = [];
  /** What the look right after the lock finds: an earlier delete by the same person, or an export that started just before. */
  const state = { deleted: exporting };
  let lookedAfterLock = false;
  const select = vi.fn(() => ({
    from: (table: PgTable) => ({
      where: () => {
        const name = getTableName(table);
        calls.push(`select ${name}`);
        // The keys, the sizes and the rows of a table, for an export.
        const inOrder = () => {
          const found = rows ? [{ key: ['1', '2', '3'], bytes: 10 }] : [];
          return Object.assign(Promise.resolve(found), { limit: async () => found });
        };
        if (name === 'madison_members')
          return Object.assign(Promise.resolve([]), { limit: async () => (role ? [{ role }] : []), orderBy: inOrder });
        // The delete's two questions: was the workspace adopted (no order), and what did staff do last (newest first).
        if (name === 'madison_audit')
          return Object.assign(Promise.resolve([]), {
            limit: async () => {
              // Right after the lock, the look for an earlier delete or export; else the look for an adoption.
              const earlier = lookedAfterLock;
              lookedAfterLock = false;
              return (earlier ? state.deleted : audit.includes('workspace.adopted')) ? [{ id: 'a1' }] : [];
            },
            orderBy: () =>
              rows
                ? inOrder()
                : { limit: async () => audit.filter((action) => action.startsWith('limits.')).map((action) => ({ action })) },
          });
        if (name === 'madison_workspaces')
          return Object.assign(Promise.resolve([]), { for: async () => ((lookedAfterLock = true), []), orderBy: inOrder });
        return Object.assign(Promise.resolve(name === 'madison_chat_sessions' ? chats.map((id) => ({ id })) : []), { orderBy: inOrder });
      },
    }),
  }));
  const insert = vi.fn((table: PgTable) => ({
    values: async (row: { action?: string }) =>
      calls.push(`insert ${getTableName(table)}${row.action?.startsWith('workspace.export') ? ` ${row.action}` : ''}`),
  }));
  const update = vi.fn((table: PgTable) => ({
    set: () => ({
      where: () => {
        calls.push(`update ${getTableName(table)}`);
        return Object.assign(Promise.resolve(), { returning: async () => [{ id: 'acme' }] });
      },
    }),
  }));
  const remove = vi.fn((table: PgTable) => ({ where: async () => (calls.push(`delete ${getTableName(table)}`), { rowCount: 0 }) }));
  const execute = vi.fn(async () => calls.push('wait for open work'));
  const database = { execute, select, insert, update, delete: remove, transaction: async (run: (tx: unknown) => unknown) => run(database) };
  return { database, calls, state };
}

describe('the export and the delete, for the owner only', () => {
  const owner = { kind: 'member-row' as const, userId: 'u1' };

  it('a member who is not the owner gets 403, and the brain is not read', async () => {
    const { database } = fakeDb({ role: 'admin' });
    const brain = vi.fn();
    const chatEvents = vi.fn();
    await expect(
      exportWorkspace({ workspaceId: 'acme', owner, inWorkspace: (_id, run) => run(database as never), brain, chatEvents }),
    ).rejects.toMatchObject({ status: 403 });
    expect(brain).not.toHaveBeenCalled();
    expect(chatEvents).not.toHaveBeenCalled();
  });

  it('the export has every event of each chat, which only the workspace object holds, in parts', async () => {
    const { database, calls } = fakeDb({ role: 'owner', chats: ['c1', 'c2'] });
    const stored = [1, 2, 3].map((seq) => ({
      seq,
      sessionId: 'c1',
      ts: '2026-12-21T08:00:00.000Z',
      type: 'user.message',
      payload: { seq },
    }));
    const chatEvents = vi.fn(async (chatId: string, after: number) =>
      chatId === 'c1' ? stored.filter(({ seq }) => seq > after).slice(0, 2) : [],
    );
    const { body } = await exportWorkspace({
      workspaceId: 'acme',
      owner,
      inWorkspace: (_id, run) => run(database as never),
      brain: async () => null,
      chatEvents,
    });
    const files = await unzip(body);
    expect(JSON.parse(files['chats/c1.json']!)).toEqual(stored.slice(0, 2));
    expect(JSON.parse(files['chats/c1.2.json']!)).toEqual(stored.slice(2));
    expect(files).not.toHaveProperty(['chats/c1.3.json']);
    expect(JSON.parse(files['chats/c2.json']!)).toEqual([]);
    expect(JSON.parse(files['manifest.json']!)).toMatchObject({ chats: 2 });
    expect(calls).toContain('insert madison_audit workspace.exported');
  });

  it('a second export within a minute is refused, before the brain is read', async () => {
    const { database, calls } = fakeDb({ role: 'owner', exporting: true });
    const brain = vi.fn();
    await expect(
      exportWorkspace({ workspaceId: 'acme', owner, inWorkspace: (_id, run) => run(database as never), brain }),
    ).rejects.toMatchObject({ status: 429 });
    expect(brain).not.toHaveBeenCalled();
    expect(calls.filter((call) => call.startsWith('insert'))).toEqual([]);
  });

  it('the export reads the rows of every table by its primary key', async () => {
    const { body } = await exportWorkspace({
      workspaceId: 'acme',
      owner,
      inWorkspace: (_id, run) => run(fakeDb({ role: 'owner', rows: true }).database as never),
      brain: async () => null,
    });
    const files = await unzip(body);
    const { rows } = JSON.parse(files['manifest.json']!) as { rows: Record<string, number> };
    const tables = [db.madisonWorkspaces, ...WORKSPACE_TABLES].map(getTableName);
    expect(Object.keys(rows)).toEqual(tables);
    expect(new Set(Object.values(rows))).toEqual(new Set([1]));
  });

  it('an export whose chats cannot be read ends as a failed download, with a line in the log', async () => {
    const log = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const { database } = fakeDb({ role: 'owner', chats: ['c1'] });
    const { body } = await exportWorkspace({
      workspaceId: 'acme',
      owner,
      inWorkspace: (_id, run) => run(database as never),
      brain: async () => null,
      chatEvents: async () => Promise.reject(new Error('down')),
    });
    await expect(unzip(body)).rejects.toThrow('down');
    expect(log).toHaveBeenCalledOnce();

    // A file of the brain that ends too early.
    async function* files() {
      yield { path: 'a.png', size: 9, crc: 0, body: new Blob(['abc']).stream() as ReadableStream<Uint8Array> };
    }
    const short = await exportWorkspace({
      workspaceId: 'acme',
      owner,
      inWorkspace: (_id, run) => run(fakeDb({ role: 'owner' }).database as never),
      brain: async () => ({ files: files() }),
    });
    await expect(unzip(short.body)).rejects.toThrow('not the size it had');
    expect(log).toHaveBeenCalledTimes(2);

    // A person who stops the download in the middle of a read is no failure.
    let go = () => {};
    const slow = new Promise<void>((done) => (go = done));
    async function* one() {
      await slow;
      yield { path: 'a.md', data: new TextEncoder().encode('x') };
    }
    const stopped = await exportWorkspace({
      workspaceId: 'acme',
      owner,
      inWorkspace: (_id, run) => run(fakeDb({ role: 'owner' }).database as never),
      brain: async () => ({ files: one() }),
    });
    const reader = stopped.body.getReader();
    const next = reader.read();
    const end = reader.cancel();
    go();
    await Promise.all([next, end]);
    expect(log).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });

  it('the export of a brain asks for the owner again while it sends the files', async () => {
    const log = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const { database } = fakeDb({ role: 'owner' });
    const { database: noOwner } = fakeDb({ role: 'member' });
    let isOwner = true;
    let sent = 0;
    async function* files() {
      for (; sent < 5000; sent += 1) {
        if (sent === 20) isOwner = false;
        yield { path: `${sent}.md`, data: new TextEncoder().encode('x') };
      }
    }
    const { body } = await exportWorkspace({
      workspaceId: 'acme',
      owner,
      inWorkspace: (_id, run) => run((isOwner ? database : noOwner) as never),
      brain: async () => ({ files: files() }),
    });
    await expect(unzip(body)).rejects.toMatchObject({ status: 403 });
    expect(sent).toBeLessThan(200);
    // No fault, so no line in the log.
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('the export reads each part when the download comes to it, in the scope of its request, and asks for the owner each time', async () => {
    const chats = ['c1', 'c2'];
    const { database, calls } = fakeDb({ role: 'owner', chats });
    const { database: noOwner } = fakeDb({ role: 'member', chats });
    const request = new AsyncLocalStorage<string>();
    let isOwner = true;
    const read: string[] = [];
    const start = () =>
      request.run('the request', () =>
        exportWorkspace({
          workspaceId: 'acme',
          owner,
          inWorkspace: (_id, run) => {
            expect(request.getStore()).toBe('the request');
            return run((isOwner ? database : noOwner) as never);
          },
          brain: async () => null,
          chatEvents: async (chatId, after) => {
            expect(request.getStore()).toBe('the request');
            read.push(`${chatId} ${after}`);
            return after < 3
              ? [{ seq: after + 1, sessionId: chatId, ts: '2026-12-21T08:00:00.000Z', type: 'user.message', payload: {} }]
              : [];
          },
        }),
      );

    const { body } = await start();
    expect(calls).toContain('insert madison_audit workspace.exported');
    expect(read).toEqual([]);
    const files = await unzip(body);
    expect(read).toEqual(chats.flatMap((chat) => [0, 1, 2, 3].map((after) => `${chat} ${after}`)));
    expect(Object.keys(files).filter((path) => path.startsWith('chats/c2'))).toEqual([
      'chats/c2.json',
      'chats/c2.2.json',
      'chats/c2.3.json',
    ]);
    expect(Object.keys(files).at(-1)).toBe('manifest.json');

    // A person who is not the owner any more gets no more of it.
    read.length = 0;
    const second = await start();
    isOwner = false;
    await expect(unzip(second.body)).rejects.toMatchObject({ status: 403 });
    expect(read).toEqual([]);
  });

  it('is one zip: the manifest, the rows, and the brain as files (hosted) or as its zip (self-hosted)', async () => {
    const text = (value: string) => new TextEncoder().encode(value);
    async function* files() {
      yield { path: 'CLAUDE.md', data: text('# Madison') };
      yield { path: 'assets/a.png', size: 3, crc: 0x352441c2, body: new Blob(['abc']).stream() as ReadableStream<Uint8Array> };
    }
    const exported = async (brain: WorkspaceBrain | null) => {
      const { body } = await exportWorkspace({
        workspaceId: 'acme',
        owner,
        inWorkspace: (_id, run) => run(fakeDb({ role: 'owner' }).database as never),
        brain: async () => brain,
      });
      return unzip(body);
    };
    const hosted = await exported({ files: files() });
    expect(JSON.parse(hosted['manifest.json']!)).toMatchObject({ version: 3, workspaceId: 'acme', brain: 'brain/' });
    expect(hosted['rows/madison_workspaces.json']).toBe('[]');
    expect(hosted['brain/CLAUDE.md']).toBe('# Madison');
    expect(hosted['brain/assets/a.png']).toBe('abc');
    const selfHosted = await exported({ zip: text('the zip') });
    expect(JSON.parse(selfHosted['manifest.json']!).brain).toBe('brain.zip');
    expect(selfHosted['brain.zip']).toBe('the zip');
    expect(JSON.parse((await exported(null))['manifest.json']!).brain).toBeNull();
  });

  it('the delete needs the id typed, before anything is touched', async () => {
    const { database, calls } = fakeDb({ role: 'owner' });
    const stores = {
      brain: { exportFiles: vi.fn(), hasFiles: vi.fn(), deleteAll: vi.fn() },
      state: { chatEvents: vi.fn(), destroy: vi.fn() },
    };
    const inWorkspace = vi.fn((_id: string, run: (db: never) => unknown) => run(database as never)) as never;
    for (const confirm of [undefined, '', 'ACME', 'acme ', 'other'])
      await expect(deleteWorkspace({ workspaceId: 'acme', confirm, owner, inWorkspace, stores, takeLogin })).rejects.toMatchObject({
        status: 400,
      });
    expect(calls).toEqual([]);
    expect(stores.state.destroy).not.toHaveBeenCalled();
  });

  it('the delete by a member who is not the owner stops at 403, with nothing removed', async () => {
    const { database, calls } = fakeDb({ role: 'member' });
    const stores = {
      brain: { exportFiles: vi.fn(), hasFiles: vi.fn(), deleteAll: vi.fn() },
      state: { chatEvents: vi.fn(), destroy: vi.fn() },
    };
    const ended = vi.fn();
    await expect(
      deleteWorkspace({
        workspaceId: 'acme',
        confirm: 'acme',
        owner,
        inWorkspace: (_id, run) => run(database as never),
        stores,
        takeLogin: ended,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(calls.filter((call) => call.startsWith('delete'))).toEqual([]);
    expect(stores.brain.deleteAll).not.toHaveBeenCalled();
    expect(ended).not.toHaveBeenCalled();
    expect(stores.state.destroy).not.toHaveBeenCalled();
  });

  it('the delete by the owner removes the state, then the files, then every table, writes its audit row, and then ends the Zernio login', async () => {
    const { database, calls } = fakeDb({ role: 'owner' });
    const order: string[] = [];
    const stores = {
      brain: {
        exportFiles: vi.fn(),
        hasFiles: vi.fn(),
        deleteAll: vi.fn(async () => {
          // What was open before the mark has ended, so the files go while a failure can still be run again.
          expect(calls).toContain('wait for open work');
          order.push('brain');
        }),
      },
      state: { chatEvents: vi.fn(), destroy: vi.fn(async () => void order.push('state')) },
    };
    const { loginEnded } = await deleteWorkspace({
      workspaceId: 'acme',
      confirm: 'acme',
      owner,
      inWorkspace: (_id, run) => run(database as never),
      stores,
      takeLogin: async () => {
        // No transaction is open any more that could store a new login after this, and the rows are still there.
        expect(calls).toContain('wait for open work');
        expect(calls.some((call) => call.startsWith('delete'))).toBe(false);
        return async () => {
          // After the transaction: Zernio is never asked for a delete that fails.
          expect(calls.at(-1)).toBe('insert madison_audit');
          order.push('login');
          throw new Error('Zernio is away');
        };
      },
    });
    expect(loginEnded).toBe(false);
    // The files twice: a request that was under way may have written one between the first time and the rows.
    expect(order).toEqual(['state', 'brain', 'login', 'brain']);
    const deletes = calls.filter((call) => call.startsWith('delete'));
    // The workspace's own row is not deleted: it stays, emptied, as a tombstone of its id. So do the numbers of each day.
    expect(KEPT_TABLES.map(getTableName)).toEqual(['madison_usage']);
    expect(deletes).toEqual([
      ...WORKSPACE_TABLES.filter((table) => !KEPT_TABLES.includes(table)).map((table) => `delete ${getTableName(table)}`),
      'delete madison_auth_sessions',
    ]);
    // After every transaction that was open before the mark, so that what they wrote goes too.
    expect(calls.indexOf('wait for open work')).toBeGreaterThan(calls.indexOf('update madison_workspaces'));
    expect(calls.indexOf('wait for open work')).toBeLessThan(calls.indexOf(deletes[0]!));
    // The sign-up's record says when the account may have a new workspace.
    expect(calls).not.toContain('update madison_signups');
    expect(calls.at(-1)).toBe('insert madison_audit');
  });

  const run = (database: unknown, stores: unknown) =>
    deleteWorkspace({
      workspaceId: 'acme',
      confirm: 'acme',
      owner,
      inWorkspace: (_id, work) => work(database as never),
      stores: stores as never,
      takeLogin,
    });
  const twoStores = () => ({
    brain: { exportFiles: vi.fn(), hasFiles: vi.fn(), deleteAll: vi.fn(async () => {}) },
    state: { chatEvents: vi.fn(), destroy: vi.fn(async () => {}) },
  });

  it('refuses a workspace that came from an older install, before anything is touched', async () => {
    const { database, calls } = fakeDb({ role: 'owner', audit: ['workspace.adopted'] });
    const stores = twoStores();
    await expect(run(database, stores)).rejects.toMatchObject({ status: 409 });
    expect(calls.filter((call) => !call.startsWith('select'))).toEqual([]);
    expect(stores.state.destroy).not.toHaveBeenCalled();
    expect(stores.brain.deleteAll).not.toHaveBeenCalled();
  });

  it('stops when a run does not end: the rows stay, and the same call goes on later', async () => {
    const { database, calls } = fakeDb({ role: 'owner' });
    const stores = twoStores();
    stores.state.destroy.mockRejectedValueOnce(new Error('stopping the run took too long'));
    await expect(run(database, stores)).rejects.toThrow('took too long');
    expect(stores.brain.deleteAll).not.toHaveBeenCalled();
    expect(calls.filter((call) => call.startsWith('delete'))).toEqual([]);
    await run(database, stores);
    expect(calls.at(-1)).toBe('insert madison_audit');
  });

  it('answers a second delete by the same person as done, and keeps the record of the first', async () => {
    // The first one ends while the second one waits for the runs to stop: the members are gone by then.
    const second = fakeDb({ role: 'owner' });
    const stores = twoStores();
    stores.brain.deleteAll.mockImplementationOnce(async () => void (second.state.deleted = true));
    expect(await run(second.database, stores)).toEqual({ removed: {}, loginEnded: true });
    expect(second.calls.filter((call) => /^(delete|insert)/.test(call))).toEqual([]);
    // It ended before the second one began.
    const late = fakeDb({ role: null, audit: ['limits.suspended'] });
    late.state.deleted = true;
    const untouched = twoStores();
    expect(await run(late.database, untouched)).toEqual({ removed: {}, loginEnded: true });
    expect(late.calls.filter((call) => !call.startsWith('select'))).toEqual([]);
    expect(untouched.state.destroy).not.toHaveBeenCalled();
  });

  it('is done when only the second look for files fails', async () => {
    const { database } = fakeDb({ role: 'owner' });
    const stores = twoStores();
    stores.brain.deleteAll.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('R2 is down'));
    await expect(run(database, stores)).resolves.toHaveProperty('removed');
  });
});
