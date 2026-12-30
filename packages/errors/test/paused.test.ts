import { describe, expect, it } from 'vitest';
import { isPausedText, messageRefusal, pausedRun, pausedText, pausedWeb } from '../src/paused.ts';

const AGAIN = new Date('2026-12-22T00:00:00.000Z');

describe('the texts of a paused workspace', () => {
  it('a message says that it did not run, and why, until when and whom to ask', () => {
    expect(messageRefusal(pausedText(AGAIN))).toBe(
      'Your message did not run. Madison is paused for this workspace because of unusually high use. Our team was told. It starts again at 2026-12-22 00:00 UTC. Write to zernio.com/support.',
    );
    expect(messageRefusal(messageRefusal(pausedText(AGAIN)))).toBe(messageRefusal(pausedText(AGAIN)));
    expect(messageRefusal('This workspace is suspended.')).toBe('This workspace is suspended.');
  });

  it('are known again after they were stored; another text is not', () => {
    for (const again of [AGAIN, null])
      for (const text of [pausedText(again), messageRefusal(pausedText(again)), pausedRun(again), `Review failed: ${pausedText(again)}`])
        expect(isPausedText(text)).toBe(true);
    expect(isPausedText(pausedWeb(AGAIN))).toBe(false);
    expect(isPausedText('Say to the person: Madison is paused for this workspace')).toBe(false);
  });
});
