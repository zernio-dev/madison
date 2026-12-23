// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { ChangeItem, FeedItem, KeywordAuditItem, Problem, ReportEntry } from '@madison/core/madison';
import { brainNodeAsk, changeAsk, chatHref, feedItemAsk, keywordAsk, problemAsk, readAsk, reportAsk, useAskMadison } from './ask-madison';

const push = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

describe('chatHref', () => {
  it('opens the chat page with the token of the ask', () => {
    expect(chatHref({ token: 't1' })).toBe('/chat?ask=t1');
  });
});

describe('useAskMadison', () => {
  it('stores the ask under a token and opens the chat with it on this host', () => {
    const { result } = renderHook(() => useAskMadison());

    result.current({ title: 'Overspending', text: '@alert/65f0000000000000000000a1 ' });

    const href = push.mock.calls[0][0] as string;
    expect(href).toMatch(/^\/chat\?ask=/);
    expect(readAsk(new URL(href, 'http://localhost').searchParams.get('ask') ?? '')).toEqual({
      title: 'Overspending',
      text: '@alert/65f0000000000000000000a1 ',
    });
  });
});

describe('ask builders', () => {
  const ID = '65f0000000000000000000a1';

  it("cite the record as a reference ready to type after, under the record's own title", () => {
    expect(feedItemAsk({ id: ID, kind: 'alert', title: 'Bike bags is overspending' } as FeedItem)).toEqual({
      title: 'Bike bags is overspending',
      text: `@alert/${ID} `,
    });
    expect(problemAsk({ id: ID, headline: 'Spend is twice the usual' } as Problem)).toEqual({
      title: 'Spend is twice the usual',
      text: `@signal/${ID} `,
    });
    expect(keywordAsk({ id: ID, text: 'cat stickers' } as KeywordAuditItem)).toEqual({ title: 'cat stickers', text: `@keyword/${ID} ` });
    expect(changeAsk({ id: ID, text: 'mia@example.com changed a campaign budget' } as ChangeItem)).toEqual({
      title: 'mia@example.com changed a campaign budget',
      text: `@change/${ID} `,
    });
  });

  it('cite a knowledge file by its catalog token, not a record id', () => {
    expect(brainNodeAsk({ title: 'Ideal customer', ref: 'knowledge/business/icp.md' })).toEqual({
      title: 'Ideal customer',
      text: '@knowledge/business/icp.md ',
    });
  });

  it('cite a feed item by its own kind, so a brief or a weekly review is not read as an alert', () => {
    expect(feedItemAsk({ id: ID, kind: 'brief', title: 'A steady Monday' } as FeedItem).text).toBe(`@brief/${ID} `);
    expect(feedItemAsk({ id: ID, kind: 'weekly', title: 'A steady week' } as FeedItem).text).toBe(`@weekly/${ID} `);
  });

  it('cite a report by its sweep, titled by its kind and the day it was built', () => {
    const entry = { id: ID, builtAt: '2026-10-14T06:05:00.000Z', report: { kind: 'daily' } } as ReportEntry;
    expect(reportAsk({ entry, timeZone: 'Europe/Madrid' })).toEqual({ title: 'Daily report, Wed 14 Oct', text: `@report/${ID} ` });
  });
});
