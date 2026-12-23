import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  listStream: vi.fn(),
  listProblems: vi.fn(),
  listChanges: vi.fn(),
  readAgentCatalog: vi.fn(),
  warn: vi.fn(),
}));
vi.mock('../feed/list-stream', () => ({ listStream: h.listStream }));
vi.mock('../feed/list-problems', () => ({ listProblems: h.listProblems }));
vi.mock('../feed/list-changes', () => ({ listChanges: h.listChanges }));
vi.mock('../services/agent-client', () => ({ readAgentCatalog: h.readAgentCatalog }));
vi.mock('@madison/core/logger', () => ({ logger: { warn: h.warn } }));

import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { listRecordReferences } from '../chat/list-record-references';
import { readChatCatalog } from '../chat/read-catalog';
import { isRecordKind, parseRecordRef, recordRef, reportReferenceTitle } from '../chat/record-references';

const NOW = new Date('2026-11-09T12:00:00Z');
const id = (n: number) => `65f0000000000000000000${String(n).padStart(2, '0')}`;
const item = ({
  n,
  kind = 'alert',
  title = `Item ${n}`,
  platform = 'google',
  at = '2026-11-08T09:30:00.000Z',
}: {
  n: number;
  kind?: string;
  title?: string;
  platform?: string;
  at?: string;
}) => ({
  type: 'item',
  id: id(n),
  at,
  kind,
  item: { id: id(n), kind, title, platform },
});
const report = ({
  n,
  kind = 'daily',
  platform = 'google',
  builtAt = '2026-11-09T07:05:00.000Z',
}: {
  n: number;
  kind?: string;
  platform?: string;
  builtAt?: string;
}) => ({
  type: 'report',
  id: id(n),
  at: builtAt,
  kind: kind === 'daily' ? 'brief' : 'weekly',
  entry: { id: id(n), platform, builtAt, report: { kind } },
});

beforeEach(() => {
  vi.resetAllMocks();
  h.listStream.mockResolvedValue({ items: [], total: 0 });
  h.listProblems.mockResolvedValue({ items: [], total: 0 });
  h.listChanges.mockResolvedValue({ items: [], total: 0, options: { actors: [], resourceTypes: [], clients: [] } });
});

describe('record references', () => {
  it('builds the ref that follows the @ from a kind and an id, and reads it back', () => {
    expect(recordRef({ kind: 'alert', id: id(1) })).toBe(`alert/${id(1)}`);
    expect(parseRecordRef(`signal/${id(2)}`)).toEqual({ kind: 'signal', id: id(2) });
    expect(parseRecordRef(recordRef({ kind: 'keyword', id: id(3) }))).toEqual({ kind: 'keyword', id: id(3) });
  });
  it('reads nothing from a catalog path, a kind it does not know, an id that is not 24 hex characters or a longer path', () => {
    expect(parseRecordRef('assets/brand/logo.svg')).toBeNull();
    expect(parseRecordRef(`campaign/${id(1)}`)).toBeNull();
    expect(parseRecordRef('alert/65f0abcd')).toBeNull();
    expect(parseRecordRef(`alert/${id(1)}/more`)).toBeNull();
    expect(parseRecordRef(`toString/${id(1)}`)).toBeNull();
    expect(parseRecordRef('alert')).toBeNull();
  });
  it('knows every feed kind, and no name an object merely inherits', () => {
    expect(['alert', 'brief', 'digest', 'weekly', 'report', 'signal', 'keyword', 'change'].every(isRecordKind)).toBe(true);
    expect(isRecordKind('constructor')).toBe(false);
  });
  it("titles a report by its kind and the day it was built in the account's time zone", () => {
    expect(reportReferenceTitle({ kind: 'daily', builtAt: '2026-11-08T23:30:00.000Z', timeZone: 'Europe/Madrid' })).toBe(
      'Daily report, Mon 9 Nov',
    );
    expect(reportReferenceTitle({ kind: 'weekly', builtAt: '2026-11-02T07:00:00.000Z', timeZone: 'Europe/Madrid' })).toBe(
      'Weekly report, Mon 2 Nov',
    );
  });
});

describe('listRecordReferences', () => {
  it('reads the last 30 days of both accounts through the lists the tabs read', async () => {
    await listRecordReferences({ workspaceId: 'zernio', now: NOW });

    expect(h.listStream).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'zernio', days: 30, skip: 0, now: NOW }));
    expect(h.listStream.mock.calls[0][0]).not.toHaveProperty('platform');
    expect(h.listProblems).toHaveBeenCalledWith({ workspaceId: 'zernio', days: 30, skip: 0, limit: 15, now: NOW });
    expect(h.listChanges).toHaveBeenCalledWith({ workspaceId: 'zernio', days: 30, skip: 0, limit: 15, now: NOW });
  });

  it('describes each record as a catalog reference: its token, its title, its platform, its moment, its group', async () => {
    h.listStream.mockResolvedValue({
      items: [
        report({ n: 1 }),
        item({ n: 2, title: 'Bike bags is overspending' }),
        item({ n: 3, kind: 'weekly', title: 'A steady week', platform: 'meta', at: '2026-11-02T08:00:00.000Z' }),
        item({ n: 4, kind: 'digest', title: 'Google changed two bids' }),
      ],
      total: 4,
    });
    h.listProblems.mockResolvedValue({
      items: [{ id: id(5), headline: 'Spend is twice the usual', platform: 'meta', firstSeenAt: '2026-11-07T15:00:00.000Z' }],
      total: 1,
    });
    h.listChanges.mockResolvedValue({
      items: [{ id: id(7), text: 'mia@example.com changed a campaign budget', platform: 'google', at: '2026-11-09T10:15:00.000Z' }],
    });

    expect(await listRecordReferences({ workspaceId: 'zernio', now: NOW })).toEqual([
      {
        ref: `report/${id(1)}`,
        kind: 'report',
        title: 'Daily report, Mon 9 Nov',
        description: 'Google',
        at: '2026-11-09T07:05:00.000Z',
        timeZone: 'Europe/Berlin',
        group: 'Reports',
        mediaType: null,
      },
      {
        ref: `alert/${id(2)}`,
        kind: 'alert',
        title: 'Bike bags is overspending',
        description: 'Google',
        at: '2026-11-08T09:30:00.000Z',
        timeZone: 'Europe/Berlin',
        group: 'Alerts',
        mediaType: null,
      },
      {
        ref: `weekly/${id(3)}`,
        kind: 'weekly',
        title: 'A steady week',
        description: 'Meta',
        at: '2026-11-02T08:00:00.000Z',
        timeZone: 'America/New_York',
        group: 'Reports',
        mediaType: null,
      },
      {
        ref: `digest/${id(4)}`,
        kind: 'digest',
        title: 'Google changed two bids',
        description: 'Google',
        at: '2026-11-08T09:30:00.000Z',
        timeZone: 'Europe/Berlin',
        group: 'Digests',
        mediaType: null,
      },
      {
        ref: `signal/${id(5)}`,
        kind: 'signal',
        title: 'Spend is twice the usual',
        description: 'Meta',
        at: '2026-11-07T15:00:00.000Z',
        timeZone: 'America/New_York',
        group: 'Signals',
        mediaType: null,
      },
      {
        ref: `change/${id(7)}`,
        kind: 'change',
        title: 'mia@example.com changed a campaign budget',
        description: 'Google',
        at: '2026-11-09T10:15:00.000Z',
        timeZone: 'Europe/Berlin',
        group: 'Changes',
        mediaType: null,
      },
    ]);
  });

  it('keeps the 15 newest of each group of the stream, so a run of alerts does not push the reports out', async () => {
    const alerts = Array.from({ length: 20 }, (_, index) => item({ n: index + 1 }));
    h.listStream.mockResolvedValue({ items: [...alerts, report({ n: 30 }), report({ n: 31, kind: 'weekly' })], total: 22 });

    const references = await listRecordReferences({ workspaceId: 'zernio', now: NOW });

    expect(references.filter((reference) => reference.group === 'Alerts').map((reference) => reference.ref)).toEqual(
      alerts.slice(0, 15).map((alert) => `alert/${alert.id}`),
    );
    expect(references.filter((reference) => reference.group === 'Reports').map((reference) => reference.title)).toEqual([
      'Daily report, Mon 9 Nov',
      'Weekly report, Mon 9 Nov',
    ]);
  });
});

describe('readChatCatalog', () => {
  const agent = {
    commands: [
      { name: 'keyword-audit', kind: 'skill', title: 'Keyword audit', description: 'Judge every keyword.', hint: null, group: 'Analyse' },
    ],
    references: [
      { ref: 'products/gravel-bikes', kind: 'product', title: 'Gravel bikes', description: '', group: 'Products', mediaType: null },
    ],
  };
  const alertOnly = () => h.listStream.mockResolvedValue({ items: [item({ n: 2, title: 'Bike bags is overspending' })], total: 1 });

  it("puts Madison's records after what madison-agentd offers", async () => {
    h.readAgentCatalog.mockResolvedValue(agent);
    alertOnly();

    const catalog = await readChatCatalog({ workspaceId: 'zernio' });

    expect(catalog.commands).toEqual(agent.commands);
    expect(catalog.references.map((reference) => reference.ref)).toEqual(['products/gravel-bikes', `alert/${id(2)}`]);
  });

  it('still offers the records, with no commands, while madison-agentd cannot be reached', async () => {
    h.readAgentCatalog.mockRejectedValue(
      new ApiError({ code: ErrorCodes.INTERNAL_ERROR, status: 502, message: 'madison-agentd is unreachable' }),
    );
    alertOnly();

    expect(await readChatCatalog({ workspaceId: 'zernio' })).toEqual({
      commands: [],
      references: [
        {
          ref: `alert/${id(2)}`,
          kind: 'alert',
          title: 'Bike bags is overspending',
          description: 'Google',
          at: '2026-11-08T09:30:00.000Z',
          timeZone: 'Europe/Berlin',
          group: 'Alerts',
          mediaType: null,
        },
      ],
    });
    expect(h.warn).toHaveBeenCalledWith(expect.stringContaining('catalog not read from madison-agentd'), {
      error: 'madison-agentd is unreachable',
    });
  });

  it('fails when the records themselves cannot be read', async () => {
    h.readAgentCatalog.mockResolvedValue(agent);
    h.listStream.mockRejectedValue(new Error('connection refused'));

    await expect(readChatCatalog({ workspaceId: 'zernio' })).rejects.toThrow('connection refused');
  });
});
