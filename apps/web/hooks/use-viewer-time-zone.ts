'use client';

import { useSyncExternalStore } from 'react';

const never = () => () => {};
const viewerZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const serverZone = () => 'UTC';

/**
 * The time zone of the person who looks, for a moment: a run, an alert, a change, a review. A day of figures ("30 Nov to 6 Dec", the
 * date of a report) is the ad account's day and keeps the account's zone, because the ad platform counts by it. A page that the server
 * makes says UTC until the browser takes over.
 */
export const useViewerTimeZone = (): string => useSyncExternalStore(never, viewerZone, serverZone);
