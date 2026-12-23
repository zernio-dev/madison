'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { usePathname } from 'next/navigation';
import { type ReactNode, useState } from 'react';

import { ConfirmProvider } from '@/components/ui/confirm-dialog';
import { Toaster } from '@/components/ui/sonner';
import { NoAnswerError } from '@/libs/timed-fetch';

/** React Query's own three tries, but not after a read that ran into its time limit: the person sees the end of that wait. */
const readAgain = (failures: number, error: Error) => failures < 3 && !(error instanceof NoAnswerError && error.late);

/** What the app pages share in the browser: one React Query cache, as Zernio's app has, the toasts, and the one dialog every `useConfirm()` opens. */
export function AppProviders({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: readAgain } } }));
  // A confirm still open when the person goes to another page (Back, a link) is answered "no" there, not left over the new page.
  const page = usePathname();
  return (
    <QueryClientProvider client={client}>
      <ConfirmProvider page={page}>{children}</ConfirmProvider>
      <Toaster />
    </QueryClientProvider>
  );
}
