import { describe, expect, it } from 'vitest';

import { momentText } from '@madison/errors/paused';
import { localMoment, namedMoment, withLocalMoments } from '../retry-time';

// 14:20 UTC on a Monday: 15:20 in Madrid, 06:20 in Los Angeles, and 03:20 of Tuesday in Auckland.
const NOW = new Date('2026-12-21T14:20:00Z');
const MIDNIGHT = new Date('2026-12-22T00:00:00Z');

describe('the moment of a limit', () => {
  it('is exact, with its zone, in the text of the server', () => {
    expect(momentText(MIDNIGHT)).toBe('2026-12-22 00:00 UTC');
  });

  it('is read from a text of the server, and from no other text', () => {
    expect(namedMoment(`It starts again at ${momentText(MIDNIGHT)}. Your key is fine.`)).toEqual(MIDNIGHT);
    for (const none of ['Google is busy now.', 'It starts again tomorrow at 01:00.', 'It starts again at 2026-99-99 00:00 UTC.', ''])
      expect(namedMoment(none)).toBeNull();
  });

  it("reads in the person's own time, with the day when it is not today", () => {
    const said = (zone: string, at = MIDNIGHT) => localMoment(at, NOW, zone);
    expect(said('Europe/Madrid')).toBe('tomorrow at 01:00');
    // The same moment is still today for one person, and today again for another whose Tuesday began.
    expect(said('America/Los_Angeles')).toBe('at 16:00');
    expect(said('Pacific/Auckland')).toBe('at 13:00');
    expect(said('Europe/Madrid', new Date('2027-01-01T00:00:00Z'))).toBe('on Fri 1 Jan at 01:00');
    // A message that is read later, in the history of a chat.
    expect(said('Europe/Madrid', new Date('2026-12-18T00:00:00Z'))).toBe('on Fri 18 Dec at 01:00');
  });

  it('says "tomorrow" over the clock change: a day of 25 hours, and one of 23', () => {
    expect(localMoment(new Date('2026-10-25T23:00:00Z'), new Date('2026-10-24T22:30:00Z'), 'Europe/Madrid')).toBe('tomorrow at 00:00');
    expect(localMoment(new Date('2026-03-29T22:00:00Z'), new Date('2026-03-28T23:30:00Z'), 'Europe/Madrid')).toBe('tomorrow at 00:00');
  });

  it('changes the moments of a message in the browser, and nothing else', () => {
    const local = (text: string) => withLocalMoments(text, NOW, 'Europe/Madrid');
    expect(local('Limit reached (300 chat turns per day), try again at 2026-12-22 00:00 UTC.')).toBe(
      'Limit reached (300 chat turns per day), try again tomorrow at 01:00.',
    );
    expect(local('Chat and jobs are paused until 2027-01-01 00:00 UTC; the brain stays readable.')).toBe(
      'Chat and jobs are paused until Fri 1 Jan at 01:00; the brain stays readable.',
    );
    for (const text of [
      'The report covers 2026-12-22 00:00 UTC to now.',
      'try again at 2026-12-22 00:00 UTC+2',
      'try again at 2026-99-99 00:00 UTC',
      'at 15:00',
      '',
    ])
      expect(local(text)).toBe(text);
  });
});
