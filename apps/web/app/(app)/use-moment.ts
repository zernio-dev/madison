'use client';

import type { MadisonPlatform } from '@madison/core/madison/config';
import { formatMoment } from '@madison/core/madison/format';

import { useViewerTimeZone } from '@/hooks/use-viewer-time-zone';
import { ALL_PLATFORMS, useAccountZones, usePlatform } from './platform';

/**
 * Says a moment in the clock of the person who looks, with its zone when the ad account has another clock (`formatMoment`), for a row
 * with a text about the account. `platform`: whose account the row is about; without it, the platform that the page is narrowed to,
 * or each account.
 */
export function useMoment(): (iso: string, platform?: MadisonPlatform, options?: { withYear?: boolean }) => string {
  const timeZone = useViewerTimeZone();
  const zones = useAccountZones();
  const view = usePlatform();
  return (iso, platform = view === ALL_PLATFORMS ? undefined : view, options) =>
    formatMoment({
      iso,
      timeZone,
      accountTimeZones: zones.filter((zone) => !platform || zone.platform === platform).map((zone) => zone.timeZone),
      ...options,
    });
}
