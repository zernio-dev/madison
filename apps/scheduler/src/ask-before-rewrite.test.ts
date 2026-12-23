import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { askBeforeRewrite } from './ask-before-rewrite';

describe('askBeforeRewrite', () => {
  it('with stdin closed and no terminal, waits for nothing, writes nothing over and says how to', async () => {
    const stdin = new PassThrough();
    stdin.end();
    const lines: string[] = [];
    const answer = await askBeforeRewrite(['1234567890: update 1 - (Google) Cost per click (r-1)'], {
      stdin,
      log: (line) => lines.push(line),
    });
    expect(answer).toBe(false);
    expect(lines[0]).toContain('update 1 - (Google) Cost per click (r-1)');
    expect(lines[1]).toBe(
      'Not written over: nobody can answer here. Run it again where it can ask (without -T in docker compose exec), or add --yes to write over these rules.',
    );
  });
});
