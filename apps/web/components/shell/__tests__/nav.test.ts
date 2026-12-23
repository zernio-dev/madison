import { describe, expect, it } from 'vitest';

import { APP_NAV, appTrail, isNavActive } from '../nav';

describe('APP_NAV', () => {
  it('has the areas of Madison, in order', () => {
    expect(APP_NAV.map((item) => item.label)).toEqual(['Monitoring', 'Chat', 'Rules', 'Brain']);
  });
});

describe('isNavActive', () => {
  it('marks Monitoring only on the first page itself', () => {
    expect(isNavActive('/', '/')).toBe(true);
    expect(isNavActive('/chat', '/')).toBe(false);
  });

  it('marks a section on its page and its sub-pages', () => {
    expect(isNavActive('/chat', '/chat')).toBe(true);
    expect(isNavActive('/chat/123', '/chat')).toBe(true);
    expect(isNavActive('/chatter', '/chat')).toBe(false);
  });
});

describe('appTrail', () => {
  it('names the section of the page', () => {
    expect(appTrail('/')).toEqual([{ name: 'Monitoring' }]);
    expect(appTrail('/rules')).toEqual([{ name: 'Rules' }]);
    expect(appTrail('/chat')).toEqual([{ name: 'Chat' }]);
    expect(appTrail('/brain')).toEqual([{ name: 'Brain' }]);
    expect(appTrail('/ad-accounts')).toEqual([{ name: 'Ad accounts' }]);
    expect(appTrail('/settings')).toEqual([{ name: 'Settings' }]);
    expect(appTrail('/setup')).toEqual([{ name: 'Set up' }]);
  });

  it('puts a report under Chat, with a link back to it', () => {
    expect(appTrail('/reports/0123456789abcdef01234567')).toEqual([{ name: 'Chat', href: '/chat' }, { name: 'Report' }]);
  });

  it('falls back to Madison on a page outside the nav', () => {
    expect(appTrail('/unknown')).toEqual([{ name: 'Madison' }]);
  });
});
