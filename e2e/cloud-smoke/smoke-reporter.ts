import type { Reporter, TestCase, TestError, TestResult } from '@playwright/test/reporter';

/** One line per check: PASS, FAIL (with the first line of why, and a GitHub error) or SKIP (with why). */
export default class SmokeReporter implements Reporter {
  /** An error outside a check: the config, a hook before the checks, or the global time limit. */
  onError(error: TestError): void {
    console.log(`FAIL the smoke test: ${(error.message ?? 'an error outside the checks').split('\n')[0]}`);
    if (process.env.GITHUB_ACTIONS === 'true') console.log('::error::Smoke test failed outside its checks');
  }

  /** A line that a check prints itself, such as a chat that stays. */
  onStdOut(chunk: string | Buffer): void {
    process.stdout.write(chunk);
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const seconds = (result.duration / 1000).toFixed(1);
    if (result.status === 'passed') console.log(`PASS ${test.title} (${seconds} s)`);
    else if (result.status === 'skipped') {
      const why = test.annotations.find((note) => note.type === 'skip')?.description;
      console.log(`SKIP ${test.title}${why ? `: ${why}` : ''}`);
    } else {
      const why = (result.error?.message ?? result.status).split('\n')[0];
      console.log(`FAIL ${test.title} (${seconds} s): ${why}`);
      if (process.env.GITHUB_ACTIONS === 'true') console.log(`::error::Smoke test failed: ${test.title}`);
    }
  }
}
