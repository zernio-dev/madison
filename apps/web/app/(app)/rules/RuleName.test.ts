import { describe, expect, it } from 'vitest';

import { plainRuleName } from './RuleName';

describe('plainRuleName', () => {
  it("drops the number and the network of Madison's own rules, and leaves any other name as it is", () => {
    expect(plainRuleName('5 - (Google) Cost per click spiked in the last hour')).toBe('Cost per click spiked in the last hour');
    expect(plainRuleName('9 - (Meta) Ads shown too often to the same people')).toBe('Ads shown too often to the same people');
    expect(plainRuleName('Weekend cap - (Google) brand')).toBe('Weekend cap - (Google) brand');
    expect(plainRuleName('5 - (TikTok) Spend')).toBe('5 - (TikTok) Spend');
  });
});
