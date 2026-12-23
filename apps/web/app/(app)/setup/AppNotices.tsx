'use client';

import type { ReactNode } from 'react';

import { ModelNotice } from '../model-provider/ModelNotice';
import { EarlierDataOverApp } from './EarlierData';
import { SetupBanner } from './SetupNotice';

/** Over Monitoring: the earlier data still to choose about (self-hosted), a banner when a connection breaks, and a bar while there is no model. */
export function AppNotices({ children }: { children: ReactNode }) {
  return (
    <>
      <EarlierDataOverApp />
      <SetupBanner />
      <ModelNotice />
      {children}
    </>
  );
}
