import { useQuery } from '@tanstack/react-query';
import type { ReportCampaigns } from '@madison/core/madison';
import { getJson, MADISON_QUERY_KEY } from './paged-list';

/** Every campaign's numbers as of a report's run; they never change after it. */
export const useReportCampaigns = (reportId: string) =>
  useQuery({
    queryKey: [...MADISON_QUERY_KEY, 'report-campaigns', reportId],
    queryFn: () => getJson<ReportCampaigns>(`/api/reports/${reportId}/campaigns`),
    staleTime: Infinity,
  });
