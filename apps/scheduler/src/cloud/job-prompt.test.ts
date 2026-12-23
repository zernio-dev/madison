import { buildPrompt, TASKS } from '@madison/jobs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  readHourlyTriageInput: vi.fn(),
  readReportSnapshotInput: vi.fn(),
  readKeywordAuditInput: vi.fn(),
}));
vi.mock('@madison/core/madison/services/read-hourly-triage-input', () => ({ readHourlyTriageInput: h.readHourlyTriageInput }));
vi.mock('@madison/core/madison/services/read-report-snapshot-input', () => ({ readReportSnapshotInput: h.readReportSnapshotInput }));
vi.mock('@madison/core/madison/services/read-keyword-audit-input', () => ({ readKeywordAuditInput: h.readKeywordAuditInput }));

const { buildCloudPrompt, CLOUD_JOB_INSTALL, prepareJobPrompt, readJobInput } = await import('./job-prompt');

const JOB_ID = '65f0000000000000000000a1';
const job = (kind: string, params: Record<string, string> = {}) =>
  ({ workspaceId: 'acme', customerId: '111', jobId: JOB_ID, kind, params }) as never;
const logger = { warn: vi.fn() };
const INPUT = { account: { platform: 'google', currency: 'EUR' }, findings: [{ id: 'f1', at: new Date('2026-12-21T09:00:00Z') }] };
/** The brain's files, by their path from its root: the docs the cloud's prompts look for (Zernio's tool), and the index. */
const BRAIN: Record<string, string> = {
  'knowledge/data-sources/INDEX.md': 'the index',
  'knowledge/data-sources/zernio-mcp.md': 'zernio recipes',
};
/** A brain with the index only: the tool lines say to start from it. */
const INDEX_ONLY: Record<string, string> = { 'knowledge/data-sources/INDEX.md': 'the index' };

beforeEach(() => vi.clearAllMocks());

describe('buildCloudPrompt', () => {
  it("is madison-agentd's prompt for the same files, read from the brain once each", async () => {
    for (const brain of [BRAIN, INDEX_ONLY, {}])
      for (const kind of Object.keys(TASKS)) {
        const readFile = vi.fn(async (path: string) => brain[path] ?? null);
        const prompt = await buildCloudPrompt({ job: job(kind, { date: '2026-12-21' }), input: INPUT, readFile });
        const read = (path: string) => brain[path] ?? null;
        const install = { ...CLOUD_JOB_INSTALL, read };
        expect(prompt).toBe(buildPrompt({ kind, job: { params: { date: '2026-12-21' } }, task: TASKS[kind]!, data: INPUT, install }));
        const paths = readFile.mock.calls.map(([path]) => path);
        expect(new Set(paths).size).toBe(paths.length);
      }
  });

  it('names the brain doc of a tool when the brain has it, and the index when it has only that', async () => {
    const prompt = (brain: Record<string, string>) =>
      buildCloudPrompt({ job: job('hourly-triage'), input: INPUT, readFile: async (path) => brain[path] ?? null });
    expect(await prompt(BRAIN)).toContain('Names and recipes in `knowledge/data-sources/zernio-mcp.md`.');
    expect(await prompt(INDEX_ONLY)).toContain('Start from `knowledge/data-sources/INDEX.md`.');
    const bare = await prompt({});
    expect(bare).not.toContain('zernio-mcp.md');
    expect(bare).not.toContain('Start from');
  });

  it('names Zernio as the only tool server, and no page fetch or write', async () => {
    expect(CLOUD_JOB_INSTALL).toEqual({ servers: ['zernio'] });
    for (const kind of ['hourly-triage', 'daily-review', 'weekly-review', 'keyword-audit']) {
      const prompt = await buildCloudPrompt({ job: job(kind, { date: '2026-12-21' }), input: INPUT, readFile: async () => null });
      expect(prompt).not.toMatch(/WebFetch|fetch_page|write_knowledge_file|With Edit and Write/);
    }
  });
});

describe('prepareJobPrompt', () => {
  const readFile = async () => null;

  it('reads the input with the params the job carries, as madison-agentd receives it, and builds the prompt', async () => {
    h.readHourlyTriageInput.mockResolvedValue(INPUT);
    const triage = job('hourly-triage', { sweepId: '65f0000000000000000000b2' });
    const prepared = await prepareJobPrompt({ job: triage, readInput: () => readJobInput(triage), readFile, logger });
    expect(h.readHourlyTriageInput).toHaveBeenCalledWith({ sweepId: '65f0000000000000000000b2', jobId: JOB_ID });
    // Through JSON: a time is its text, as in madison-agentd's fetch of the input.
    expect(prepared).toEqual({ prompt: expect.stringContaining('hourly-triage'), input: JSON.parse(JSON.stringify(INPUT)) });
  });

  it('answers an input with nothing to judge itself, and a gone job with null', async () => {
    h.readHourlyTriageInput.mockResolvedValueOnce({ ...INPUT, findings: [] }).mockResolvedValueOnce(null);
    const readInput = () => readJobInput(job('hourly-triage'));
    expect(await prepareJobPrompt({ job: job('hourly-triage'), readInput, readFile, logger })).toEqual({
      empty: { summary: 'No findings to review.', findings: [], feedItems: [], notes: [] },
      input: { ...INPUT, findings: [] },
    });
    expect(await prepareJobPrompt({ job: job('hourly-triage'), readInput, readFile, logger })).toBeNull();
  });

  it("refuses an input still over the kind's cap after the cut, as madison-agentd refuses it", async () => {
    // Campaigns are not cut (fitJobInput): a review with very many of them stays over its 80,000 characters.
    const campaigns = Array.from({ length: 2_000 }, (_, i) => ({ id: `c${i}`, name: 'x'.repeat(60) }));
    const readInput = async () => ({ account: INPUT.account, campaigns });
    expect(await prepareJobPrompt({ job: job('daily-review', { date: '2026-12-20' }), readInput, readFile, logger })).toEqual({
      refused: expect.stringMatching(/^the daily-review input is too large to review \(\d+ > 80000 characters\)$/),
    });
  });

  it("reads each kind's input with its own reader, and refuses params the kind does not take", async () => {
    await readJobInput(job('daily-review', { date: '2026-12-20', customerId: '111' }));
    expect(h.readReportSnapshotInput).toHaveBeenLastCalledWith({ kind: 'daily', date: '2026-12-20', customerId: '111', jobId: JOB_ID });
    await readJobInput(job('weekly-review', { weekEnding: '2026-12-20' }));
    expect(h.readReportSnapshotInput).toHaveBeenLastCalledWith({
      kind: 'weekly',
      jobId: JOB_ID,
      date: '2026-12-20',
      customerId: undefined,
    });
    await readJobInput(job('keyword-audit', { auditId: '65f0000000000000000000c3' }));
    expect(h.readKeywordAuditInput).toHaveBeenCalledWith({ auditId: '65f0000000000000000000c3', jobId: JOB_ID });
    await expect(readJobInput(job('daily-review', { date: 'yesterday' }))).rejects.toThrow();
  });
});
