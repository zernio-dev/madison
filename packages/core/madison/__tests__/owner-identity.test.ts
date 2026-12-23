import { describe, expect, it } from 'vitest';

import { LOCAL_OWNER_ID, isOwnerId, whoIs } from '../owner-identity';

describe('who a line says did something', () => {
  it('reads "you" for the internal id of the owner, in any case and with spaces', () => {
    expect(whoIs(LOCAL_OWNER_ID)).toBe('you');
    expect(whoIs('  Local-Owner ')).toBe('you');
    expect(isOwnerId('LOCAL-OWNER')).toBe(true);
  });
  it('keeps the email of any other person', () => {
    expect(whoIs('ana@example.com')).toBe('ana@example.com');
    expect(isOwnerId('ana@example.com')).toBe(false);
  });
  it('reads "someone" for nobody', () => {
    expect(whoIs(null)).toBe('someone');
    expect(whoIs(undefined)).toBe('someone');
    expect(whoIs('  ')).toBe('someone');
  });
});
