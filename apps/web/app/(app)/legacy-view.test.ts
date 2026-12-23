import { describe, expect, it } from 'vitest';

import { isDemo, legacyViewHref } from './legacy-view';

// Zernio served every Madison area as a `?view=` of one page; the web app gives each its own page (MadisonViews.test.tsx).
describe('legacyViewHref', () => {
  it('sends ?view=chat and brain to their own page', () => {
    expect(legacyViewHref({ view: 'chat' })).toBe('/chat');
    expect(legacyViewHref({ view: 'brain' })).toBe('/brain');
  });

  it('keeps the rest of the query: the conversation, the ask token and the demo', () => {
    expect(legacyViewHref({ view: 'chat', conversation: '652f1c2e9b1e8a0012345678', ask: 't1' })).toBe(
      '/chat?conversation=652f1c2e9b1e8a0012345678&ask=t1',
    );
    expect(legacyViewHref({ demo: '1', view: 'brain' })).toBe('/brain?demo=1');
    expect(legacyViewHref({ view: 'chat', tag: ['a', 'b'], gone: undefined })).toBe('/chat?tag=a&tag=b');
  });

  it('leaves Monitoring where it is: no view, a view it does not know, or two views', () => {
    expect(legacyViewHref({})).toBeNull();
    expect(legacyViewHref({ demo: '1' })).toBeNull();
    expect(legacyViewHref({ view: 'reports' })).toBeNull();
    expect(legacyViewHref({ view: ['chat', 'brain'] })).toBeNull();
    expect(legacyViewHref({ view: 'constructor' })).toBeNull();
    expect(legacyViewHref({ view: '__proto__' })).toBeNull();
  });
});

describe('legacyViewHref of a page the app does not have', () => {
  it('leaves ?view=proposals at Monitoring, as an unknown view', () => {
    expect(legacyViewHref({ view: 'proposals' })).toBeNull();
  });
});

describe('isDemo', () => {
  it('is on for ?demo=1 only, self-hosted', () => {
    expect(isDemo({ demo: '1' }, {}, false)).toBe(true);
    expect(isDemo({ demo: 'true' }, {}, false)).toBe(false);
    expect(isDemo({}, {}, false)).toBe(false);
  });

  it("in a hosted Madison, only for the smoke test's workspace: a customer never sees made-up ad changes as their own", () => {
    expect(isDemo({ demo: '1' }, { workspaceId: 'cloud-smoke-turns' }, true)).toBe(true);
    expect(isDemo({ demo: '1' }, { workspaceId: 'w_customer' }, true)).toBe(false);
    expect(isDemo({ demo: '1' }, {}, true)).toBe(false);
    expect(isDemo({}, { workspaceId: 'cloud-smoke-turns' }, true)).toBe(false);
  });
});
