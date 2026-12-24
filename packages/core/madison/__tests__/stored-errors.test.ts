import { FAKE_SECRETS, fakeProviderError, fakeSecretsIn, leaksIn } from '@madison/errors/leaks';
import { getTableName } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { WORKSPACE_TABLES } from '../workspace-exit/tables';
import { ZernioApiError } from '../../zernio-api/client';
import {
  checkErrorText,
  jobErrorText,
  ROUTINE_WAITS,
  routineErrorText,
  storedCheckError,
  storedJobError,
  storedRoutineError,
  storedSourceError,
  withCleanErrors,
} from '../stored-errors';

const WITH_ID = / \(Error ID: ([A-Z0-9]{8})\)$/;
const RAW = [...Object.values(FAKE_SECRETS), fakeProviderError(), 'fetch failed', 'undefined', '{"error":{"code":500}}'];

/** Stores the error, and checks that the log has it under the id that the person sees, with nothing private in either. */
function stored(write: (log: (line: string) => void) => string): string {
  const lines: string[] = [];
  const text = write((line) => lines.push(line));
  const id = WITH_ID.exec(text)?.[1];
  expect(id).toBeDefined();
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain(`error ${id} `);
  expect([...leaksIn(text), ...fakeSecretsIn(text)]).toEqual([]);
  return text;
}

describe('the errors that Madison stores', () => {
  it('stores plain words with an id for any raw error, and reads them back as they are', () => {
    for (const raw of RAW) {
      const check = stored((log) => storedCheckError({ where: 'check', error: new Error(raw), log }));
      const job = stored((log) => storedJobError({ where: 'job', error: `internal: ${raw}`, log }));
      const routine = stored((log) => storedRoutineError({ where: 'routine', error: new Error(raw), log, run: 'not-started' }));
      expect([checkErrorText(check), jobErrorText(job), routineErrorText(routine)]).toEqual([check, job, routine]);
    }
  });

  it('shows no raw error that an older Madison stored', () => {
    for (const raw of RAW)
      for (const text of [checkErrorText(raw), jobErrorText(raw), jobErrorText(`internal: ${raw}`), routineErrorText(raw)]) {
        expect([...leaksIn(text), ...fakeSecretsIn(text)]).toEqual([]);
        expect(text).not.toContain(raw);
      }
  });

  it('says who can fix a check that Zernio refused for its key', () => {
    const refused = new ZernioApiError(`GET ${FAKE_SECRETS.host} answered 401`, 'http', { status: 401, said: FAKE_SECRETS.email });
    expect(stored((log) => storedCheckError({ where: 'check', error: refused, log }))).toMatch(/The owner can check Zernio in Settings\./);
    const down = new ZernioApiError('no answer', 'network');
    expect(stored((log) => storedCheckError({ where: 'check', error: down, log }))).toMatch(/^Zernio did not answer as it should/);
  });

  it("keeps the agent's own words and their id, without the code, and logs nothing twice", () => {
    const lines: string[] = [];
    const own = 'Anthropic did not answer. Later checks run as planned. (Error ID: ABCD2345)';
    expect(storedJobError({ where: 'job', error: `internal: ${own}`, log: (line) => lines.push(line) })).toBe(own);
    expect(lines).toEqual([]);
  });

  it("keeps a cap's own words, and Madison's own words for a routine that waits", () => {
    expect(jobErrorText('a cap of the workspace: This workspace is suspended.')).toBe('This workspace is suspended.');
    for (const wait of Object.values(ROUTINE_WAITS)) expect(routineErrorText(wait)).toBe(wait);
  });

  it('says that a run may have started when its message was on its way', () => {
    const text = (run: 'not-started' | 'sent' | 'sent-once') =>
      storedRoutineError({ where: 'routine', error: new Error('timeout'), log: () => {}, run });
    expect(text('sent')).toMatch(/^Madison got no clear answer when this run started\. Look for its chat first/);
    // A one-off comes round again by itself: a run by hand would be a second one.
    expect(text('sent-once')).toMatch(/She looks again in an hour, and does not run it twice\./);
    expect(text('sent-once')).not.toMatch(/run it again/);
    expect(text('not-started')).toMatch(/^Madison could not start this run\. She tries again at its next time\./);
  });

  it('stores a source that was not read in words, and keeps the rate limit readable', () => {
    const refused = new ZernioApiError(`GET /api/v1/x: 403 ${fakeProviderError()}`, 'http', { status: 403 });
    expect(stored((log) => storedSourceError({ where: 'read', error: refused, log }))).toMatch(/^Madison could not read this\./);
    const limited = new ZernioApiError(`429 ${FAKE_SECRETS.email}`, 'rate-limited', { status: 429 });
    expect(storedSourceError({ where: 'read', error: limited, log: () => {} })).toBe('rate limited');
  });

  it('exports the rows of an older Madison with no raw error, and everything else as it is', () => {
    const raw = fakeProviderError();
    const rows = {
      madison_sweeps: {
        id: 's1',
        error: raw,
        summary: { counts: { opened: 1 }, sources: { a: { status: 'failed', error: raw }, b: { status: 'ok', rows: 2 } } },
      },
      madison_events: { id: 'e1', details: { run: { kind: 'daily', status: 'failed', error: raw } } },
      madison_agent_jobs: { id: 'j1', outcome: { stored: 0, error: `internal: ${raw}` } },
      madison_chat_routines: { id: 'r1', lastError: raw },
      madison_chat_events: { id: 'c1', type: 'error', payload: { code: 'internal', message: raw } },
    };
    const names = WORKSPACE_TABLES.map((table) => getTableName(table));
    for (const [table, row] of Object.entries(rows)) {
      expect(names).toContain(table);
      expect(fakeSecretsIn(JSON.stringify(withCleanErrors(table, row)))).toEqual([]);
    }
    expect(withCleanErrors('madison_sweeps', rows.madison_sweeps)).toMatchObject({
      id: 's1',
      summary: { counts: { opened: 1 }, sources: { b: { status: 'ok', rows: 2 } } },
    });
    const event = (type: string, payload: Record<string, unknown>) => withCleanErrors('madison_chat_events', { type, payload }).payload;
    for (const cleaned of [
      event('tool.result', { toolUseId: 't', isError: true, content: raw }),
      event('session.committed', { pushed: false, error: raw }),
      event('turn.completed', { status: 'error', result: raw }),
      event('turn.completed', { status: 'other', result: raw }),
      event('turn.completed', { status: 'interrupted', result: raw }),
      event('assistant.message', { messageId: 'm', content: [{ type: 'text', text: `API Error: 400 ${raw}` }] }),
      event('assistant.message', { messageId: 'm', content: [{ type: 'text', text: `API Error (a-model): ${raw}` }] }),
      event('assistant.message', { messageId: 'm', content: [{ type: 'text', text: `API Error: 502 <html>\r\n<p>${raw}</p>` }] }),
      event('assistant.message', { messageId: 'm', content: [{ type: 'text', text: `API Error: 400 {\n  "error": ${raw}\n}` }] }),
      event('assistant.message', { messageId: 'm', content: [{ type: 'text', text: `Failed to authenticate. API Error: 401 ${raw}` }] }),
    ])
      expect(fakeSecretsIn(JSON.stringify(cleaned))).toEqual([]);
    // What is not an error is the person's own data: it leaves as it is.
    for (const [type, payload] of [
      ['tool.result', { toolUseId: 't', isError: false, content: 'a page' }],
      ['tool.result', { toolUseId: 't', isError: true, content: 'Stopped.' }],
      ['user.message', { text: 'Hi' }],
      ['turn.completed', { status: 'success', result: 'Done.' }],
      ['assistant.message', { messageId: 'm', content: [{ type: 'text', text: 'API Error: what it means\n\nMeta refused the call.' }] }],
      ['assistant.message', { messageId: 'm', content: [{ type: 'text', text: 'The log says "API Error: 400" twice today.' }] }],
      [
        'assistant.message',
        {
          messageId: 'm',
          content: [
            { type: 'text', text: 'API Error: 400 means a bad call.' },
            { type: 'tool_use', id: 't' },
          ],
        },
      ],
      ['turn.completed', { status: 'interrupted', result: null }],
      ['error', { code: 'notice', message: 'Madison has no Anthropic API key yet. The owner can add it in Settings.' }],
    ] as const)
      expect(event(type, payload)).toEqual(payload);
    // Madison's own words for a check stay true.
    const parked = {
      error: 'every source failed',
      summary: {
        sources: {
          a: { status: 'skipped', error: 'rate limited earlier in this sweep' },
          b: { status: 'failed', error: 'Madison\'s "Status" automation is not on the account: run pnpm sync-rules --apply' },
        },
      },
    };
    expect(withCleanErrors('madison_sweeps', parked)).toEqual(parked);
    const other = { id: 'x', details: null, error: null, outcome: null, summary: null, lastError: null };
    for (const table of names) expect(withCleanErrors(table, other)).toEqual(other);
  });
});
