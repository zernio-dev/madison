import { useMemo, useState } from 'react';

/** Client-side pagination over an already-loaded row array. The returned page
 *  self-clamps when the rows shrink (e.g. a filter change), so callers never
 *  land on an empty out-of-range page. A change of `resetKey` (e.g. the sort)
 *  goes back to the first page. */
export function usePagedRows<T>(rows: T[], pageSize = 25, resetKey?: string) {
  const [page, setPage] = useState(1);
  const [seenKey, setSeenKey] = useState(resetKey);
  if (seenKey !== resetKey) {
    setSeenKey(resetKey);
    setPage(1);
  }
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const safePage = Math.min(page, pages);
  const paged = useMemo(() => rows.slice((safePage - 1) * pageSize, safePage * pageSize), [rows, safePage, pageSize]);
  return { paged, page: safePage, pages, total: rows.length, pageSize, setPage };
}
