// Import it in a test file that drops an object in the middle of a run, as a restart of the platform does. There the timers go with the
// object. In a test the object is still there: its limits are minutes of the real clock, and would keep the test process open.
const timeout = globalThis.setTimeout;
const interval = globalThis.setInterval;
/** Shorter ones are the test's own waits. */
const LONG_MS = 1_000;
globalThis.setTimeout = ((work: () => void, ms = 0, ...args: []) => {
  const timer = timeout(work, ms, ...args);
  return ms >= LONG_MS ? timer.unref() : timer;
}) as typeof timeout;
globalThis.setInterval = ((work: () => void, ms = 0, ...args: []) => {
  const timer = interval(work, ms, ...args);
  return ms >= LONG_MS ? timer.unref() : timer;
}) as typeof interval;
