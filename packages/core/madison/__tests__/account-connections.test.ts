import { describe, expect, it } from 'vitest';
import { madisonAccount } from '../config';

describe('connections of the Madison accounts', () => {
  it.each([
    { platform: 'google', customerId: '1234567890', socialAccountId: '65f000000000000000000a01' },
    { platform: 'meta', customerId: 'act_1234567890', socialAccountId: '65f000000000000000000a02' },
  ])('reads the $platform account through the connection of the ads report', ({ platform, customerId, socialAccountId }) => {
    expect(madisonAccount(customerId)).toMatchObject({ platform, customerId, socialAccountId });
  });
});
