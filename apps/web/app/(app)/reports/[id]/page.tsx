import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { readChatReport } from '@madison/core/madison';

import { staffWorkspaceId, withStaffWorkspace } from '@/libs/auth';
import { chatReportParamsSchema } from '@/libs/reports/params';

import { ReportPage } from './ReportPage';

export const metadata: Metadata = { title: 'Report' };

/** A report Madison published in a chat, on its own page: the link staff share and the page the PDF prints from. */
export default async function MadisonReportPage(props: { params: Promise<{ id: string }>; searchParams: Promise<{ print?: string }> }) {
  // Every page checks, not only the layout: a client-side move between app pages re-renders the page, not the layout. In a
  // hosted Madison its workspace is open in the callback (withStaffWorkspace).
  return withStaffWorkspace(async (staff) => {
    const parsed = chatReportParamsSchema.safeParse(await props.params);
    if (!parsed.success) notFound();
    const report = await readChatReport({ workspaceId: staffWorkspaceId(staff), reportId: parsed.data.id });
    if (!report) notFound();
    const { print } = await props.searchParams;
    return <ReportPage report={report} print={print === '1'} />;
  });
}
