import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock('../../db', () => ({ getDb: h.getDb }));

import { markSetupDone, wasSetupDone } from '../setup/setup-done';
import { fakeDb, normalize, type Statement } from './fake-db';

let statements: Statement[];
beforeEach(() => {
  statements = [];
});

it('keeps the mark of a finished set-up as one row, whose time a second press moves', async () => {
  h.getDb.mockReturnValue(fakeDb({ statements, rows: [[[true]], [[false]]] }));
  // The first press makes the row, also with two tabs at once.
  expect(await markSetupDone()).toBe(true);
  expect(await markSetupDone()).toBe(false);
  expect(normalize(statements[0].text)).toMatch(
    /^insert into "madison_state" .* on conflict \("workspace_id","customer_id"\) do update set "updated_at" = \$\d+ returning \(xmax = 0\)$/,
  );
  expect(statements[0].values).toContain('install:setup-done');
});

it('reads whether the mark is there', async () => {
  h.getDb.mockReturnValue(fakeDb({ statements }));
  expect(await wasSetupDone()).toBe(false);
  expect(statements[0].values).toContain('install:setup-done');
  // A mark older than the adoption of the workspace does not count.
  expect(normalize(statements[0].text)).toMatch(
    /not exists \(select "id" from "madison_audit" where \("madison_audit"\."workspace_id" = \$\d+ and "madison_audit"\."action" = \$\d+ and "madison_audit"\."created_at" > "madison_state"\."updated_at"\)\)/,
  );
  expect(statements[0].values).toContain('workspace.adopted');
  h.getDb.mockReturnValue(fakeDb({ statements: [], rows: [[['install:setup-done']]] }));
  expect(await wasSetupDone()).toBe(true);
});
