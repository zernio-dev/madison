import { useSyncExternalStore } from 'react';

const noChange = () => () => {};

/** Whether the page's own code runs. The server draws the buttons before that, and a click in that moment would be lost. */
export const usePageRuns = (): boolean =>
  useSyncExternalStore(
    noChange,
    () => true,
    () => false,
  );
