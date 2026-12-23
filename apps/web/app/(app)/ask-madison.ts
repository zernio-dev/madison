'use client';

import { useRouter } from 'next/navigation';
import type { ChangeItem, FeedItem, KeywordAuditItem, Problem, ReportEntry } from '@madison/core/madison';
import { recordRef, reportReferenceTitle, type RecordRef } from '@madison/core/madison/chat/record-references';

import { problemWords } from './problem-words';

export interface Ask {
  title: string;
  text: string;
}

const STORAGE_PREFIX = 'madison-ask:';
const ASK_PARAM = 'ask';

/** The chat page, told to open a draft from the ask stored under `token`. */
export function chatHref({ token }: { token: string }): string {
  return `/chat?${ASK_PARAM}=${token}`;
}

/** The reference ends in a space, so what the user types next follows it. */
function askAbout({ title, record }: { title: string; record: RecordRef }): Ask {
  return { title, text: `@${recordRef(record)} ` };
}

export function feedItemAsk(item: FeedItem): Ask {
  return askAbout({ title: item.title, record: { kind: item.kind, id: item.id } });
}

export function reportAsk({ entry, timeZone }: { entry: ReportEntry; timeZone: string }): Ask {
  return askAbout({
    title: reportReferenceTitle({ kind: entry.report.kind, builtAt: entry.builtAt, timeZone }),
    record: { kind: 'report', id: entry.id },
  });
}

export function problemAsk(problem: Problem): Ask {
  return askAbout({ title: problemWords(problem).headline, record: { kind: 'signal', id: problem.id } });
}

export function keywordAsk(item: KeywordAuditItem): Ask {
  return askAbout({ title: item.text, record: { kind: 'keyword', id: item.id } });
}

/** A file of the knowledge base, cited by its catalog `@` token rather than a record id. */
export function brainNodeAsk({ title, ref }: { title: string; ref: string }): Ask {
  return { title, text: `@${ref} ` };
}

/** The company-brain skill, as its command: the person sends it, and the skill asks its first questions. */
export function buildBrainAsk(): Ask {
  return { title: 'Build my brain', text: '/company-brain ' };
}

export function changeAsk(change: ChangeItem): Ask {
  return askAbout({ title: change.text, record: { kind: 'change', id: change.id } });
}

/** The ask waits in the tab's session storage under a token, so its title never has to fit in the URL. */
export function useAskMadison(): (ask: Ask) => void {
  const router = useRouter();
  return (ask) => {
    const token = crypto.randomUUID();
    sessionStorage.setItem(STORAGE_PREFIX + token, JSON.stringify(ask));
    router.push(chatHref({ token }));
  };
}

export function readAsk(token: string): Ask | null {
  try {
    const stored = sessionStorage.getItem(STORAGE_PREFIX + token);
    return stored ? (JSON.parse(stored) as Ask) : null;
  } catch {
    return null;
  }
}

/** Rewrites the address in place: a router navigation here would land after the chat wrote `?conversation=` and drop it. */
export function dropAskParam(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete(ASK_PARAM);
  if (url.href !== window.location.href) window.history.replaceState(null, '', url);
}

export function forgetAsk(token: string): void {
  try {
    sessionStorage.removeItem(STORAGE_PREFIX + token);
  } catch {
    return;
  }
}
