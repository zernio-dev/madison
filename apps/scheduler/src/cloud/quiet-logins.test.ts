import { describe, expect, it, vi } from 'vitest';
import { renewQuietLogins, type QuietLoginPorts } from './quiet-logins';

const NOW = new Date('2026-12-21T03:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60_000).toISOString();

describe('renewQuietLogins', () => {
  it('renews each login that rested for a week, and one that fails does not stop the others', async () => {
    const renewed: string[] = [];
    const at: Record<string, string | null> = {
      busy: daysAgo(1),
      ended: daysAgo(9),
      broken: daysAgo(9),
      none: null,
      suspended: daysAgo(8),
    };
    const warn = vi.fn();
    const ports: QuietLoginPorts = {
      listIds: async () => Object.keys(at),
      renewedAt: async (id) => at[id] ?? null,
      renew: async (id) => {
        renewed.push(id);
        if (id === 'broken') throw new Error('token abc is not for a log');
        return id === 'ended' ? 'reconnect' : 'connected';
      },
      logger: { warn },
    };
    expect(await renewQuietLogins(ports, NOW)).toEqual({ renewed: 1, failed: 2 });
    expect(renewed).toEqual(['ended', 'broken', 'suspended']);
    // The log names the workspace and the kind of error, never its text.
    expect(warn.mock.calls.map(([, context]) => context)).toEqual([
      { workspaceId: 'ended', zernioLogin: 'reconnect' },
      { workspaceId: 'broken', error: 'Error' },
    ]);
  });
});
