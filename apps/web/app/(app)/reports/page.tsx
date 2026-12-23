import { redirect } from 'next/navigation';

import { requireStaff } from '@/libs/auth';

/** The reports are in Monitoring. A person gets here when they cut the end off a report's address. */
export default async function ReportsPage() {
  await requireStaff();
  redirect('/');
}
