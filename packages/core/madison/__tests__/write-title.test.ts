import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ writeTitle: vi.fn(), replaceChatTitle: vi.fn(), warn: vi.fn() }));
vi.mock('@madison/core/db', () => ({ getDb: () => ({ fake: true }) }));
vi.mock('@madison/core/logger', () => ({ logger: { warn: h.warn } }));
vi.mock('../chat/agent-backend', () => ({ agentBackend: () => ({ writeTitle: h.writeTitle }) }));
vi.mock('../repositories/chat.repository', () => ({ replaceChatTitle: h.replaceChatTitle }));

import { fitTitle, writeChatTitle } from '../chat/write-title';

const input = {
  workspaceId: 'zernio',
  sessionId: 'session',
  text: 'Why did Meta CPA jump last week on the leads campaign?',
  placeholder: 'Why did Meta CPA jump last wee',
};

describe('fitTitle', () => {
  it('drops quotes and the final period, and keeps only the first line', () => {
    expect(fitTitle('"Meta CPA jump."\nHope that helps')).toBe('Meta CPA jump');
  });
  it('cuts a long reply at a word, within the sidebar length', () => {
    const title = fitTitle('Weekly Google Ads spending anomalies by campaign');
    expect(title).toBe('Weekly Google Ads spending');
    expect(title.length).toBeLessThanOrEqual(30);
  });
  it('cuts a single long word at the limit', () => {
    expect(fitTitle('x'.repeat(50))).toHaveLength(30);
  });
});

describe('writeChatTitle', () => {
  beforeEach(() => vi.clearAllMocks());

  it('asks the agent for the title with at most 2000 characters of the message, and replaces only the placeholder', async () => {
    h.writeTitle.mockResolvedValue('"Meta leads CPA jump."');
    await writeChatTitle({ ...input, text: 'x'.repeat(5000) });
    expect(h.writeTitle).toHaveBeenCalledWith({ text: 'x'.repeat(2000) });
    expect(h.replaceChatTitle).toHaveBeenCalledWith(
      { fake: true },
      { workspaceId: 'zernio', sessionId: 'session', from: input.placeholder, to: 'Meta leads CPA jump' },
    );
  });
  it('keeps the placeholder when the title is empty', async () => {
    h.writeTitle.mockResolvedValue('  ');
    await writeChatTitle(input);
    expect(h.replaceChatTitle).not.toHaveBeenCalled();
  });
  it('keeps the placeholder and does not throw when the agent is down or writes no title', async () => {
    h.writeTitle.mockRejectedValue(new Error('madison-agentd is unreachable'));
    await expect(writeChatTitle(input)).resolves.toBeUndefined();
    expect(h.replaceChatTitle).not.toHaveBeenCalled();
    expect(h.warn).toHaveBeenCalled();
  });
});
