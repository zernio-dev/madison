'use client';

import type { ReactNode } from 'react';

import { EarlierDataOverApp } from './EarlierData';
import { SetupBanner } from './SetupNotice';

/** Over Monitoring of a self-hosted Madison: the earlier data still to choose about, and a banner when a connection breaks. */
export function AppNotices({ children }: { children: ReactNode }) {
  return (
    <>
      <EarlierDataOverApp />
      <SetupBanner />
      {children}
    </>
  );
}
