import type { Page } from '@playwright/test';

/** Next's own error page. Madison's error pages have other words: they are faults of the app, and nothing here loads them again. */
export const NEXT_ERROR = /This page couldn.t load/;

/**
 * Opens a page of the app right after a deploy. The first browser can get Next's error page then, and a reload helps. So this loads the
 * page again while it sees that error page, for `forMs`. Only that page: any other fault goes to the checks after it at once.
 *
 * It does not hide the gap: a person can meet it too. The log says how long it was, and which files of the page did not load, also when no
 * reload was needed. It names paths of files only.
 */
export async function openAfterDeploy(
  page: Page,
  path: string,
  ready: () => Promise<boolean>,
  { forMs = 60_000, waitMs = 30_000, pauseMs = 5_000, now = Date.now, say = (line: string) => console.log(line) } = {},
): Promise<void> {
  const failed = new Set<string>();
  const note = (what: string, type: string, address: string) => {
    if (type === 'script' || type === 'stylesheet') failed.add(`${what} ${new URL(address).pathname}`);
  };
  page.on('response', (answer) => {
    if (answer.status() >= 400) note(String(answer.status()), answer.request().resourceType(), answer.url());
  });
  // A reload stops the requests that still run: those are no fault.
  page.on('requestfailed', (request) => {
    const why = request.failure()?.errorText ?? 'no answer';
    if (why !== 'net::ERR_ABORTED') note(why, request.resourceType(), request.url());
  });
  const files = () => (failed.size ? ` Files that did not load: ${[...failed].slice(0, 5).join(', ')} (${failed.size}).` : '');

  /** True when Next's error page is there; false when the page is ready, or `waitMs` ended with neither. */
  const broken = async () => {
    const until = now() + waitMs;
    for (;;) {
      if (await page.getByText(NEXT_ERROR).first().isVisible()) return true;
      if ((await ready()) || now() >= until) return false;
      await page.waitForTimeout(250);
    }
  };

  const start = now();
  const seconds = () => Math.round((now() - start) / 1000);
  let again = 0;
  await page.goto(path);
  while (await broken()) {
    if (now() - start >= forMs) throw new Error(`the error page of Next stayed for ${seconds()} s, loaded again ${again} times.${files()}`);
    await page.waitForTimeout(pauseMs);
    again += 1;
    await page.goto(path);
  }
  if (again)
    say(
      `::warning::After the deploy the app showed the error page of Next for up to ${seconds()} s, loaded again ${again} times.${files()}`,
    );
  else if (failed.size) say(`::warning::After the deploy the page came, but not all of it.${files()}`);
}
