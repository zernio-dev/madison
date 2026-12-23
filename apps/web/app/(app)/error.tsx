'use client';

import { BrokenPage } from '@/components/shell/ProblemPage';

/** One page of the app broke: the menu around it still works. */
export default function AppError({ error }: { error: Error & { digest?: string } }) {
  return <BrokenPage error={error} />;
}
