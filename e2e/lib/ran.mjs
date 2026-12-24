import { basename } from 'node:path';

/**
 * Of the files that a part has to run, those that ran no test: not there, empty, or with every test skipped.
 * @param {string[]} files
 * @param {{ titlePath: () => string[], results: { status: string }[] }[]} tests
 */
export function filesWithNoTest(files, tests) {
  const ran = new Set(
    tests.filter((test) => test.results.some(({ status }) => status !== 'skipped')).map((test) => basename(test.titlePath()[2])),
  );
  return files.filter((file) => !ran.has(file));
}

/** A reporter of Playwright that makes a part red when one of its `files` ran no test. A run of one file looks at that file only. */
export default class Ran {
  constructor({ files }) {
    const named = process.argv.filter((word) => word.endsWith('.spec.ts')).map((path) => basename(path));
    this.files = named.length > 0 ? named : files;
  }
  onBegin(_config, suite) {
    this.suite = suite;
  }
  onEnd() {
    const none = filesWithNoTest(this.files, this.suite?.allTests() ?? []);
    if (none.length === 0) return undefined;
    console.error(`::error::No test ran of ${none.join(', ')}`);
    return { status: 'failed' };
  }
}
