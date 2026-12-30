import { describe, expect, it } from 'vitest';
import { FAKE_SECRETS, fakeProviderError, fakeSecretsIn, leaksIn } from '../src/leaks.ts';
import { errorForLog, errorIdOf, hasErrorId, PlainError, reportError, storedErrorText } from '../src/index.ts';

const PLAIN = 'The check could not finish. Madison tries again in an hour.';

describe('reportError', () => {
  it('gives the plain text with an id, and logs the same id with what happened', () => {
    const lines: string[] = [];
    const cause = Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' });
    const reported = reportError({
      where: 'sweep',
      error: new Error('no answer', { cause }),
      text: PLAIN,
      log: (line) => lines.push(line),
    });
    expect(reported.text).toBe(`${PLAIN} (Error ID: ${reported.id})`);
    expect(reported.id).toMatch(/^[2-9A-HJKMNP-TV-Z]{8}$/);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      new RegExp(`^error ${reported.id} sweep: Error: no answer <- Error ECONNREFUSED: connect failed \\[at .*report-error\\.test\\.ts:`),
    );
  });

  it('puts nothing of an error full of private values in the text', () => {
    const { text } = reportError({ where: 'chat', error: new Error(fakeProviderError()), text: PLAIN, log: () => {} });
    expect(leaksIn(text)).toEqual([]);
    expect(fakeSecretsIn(text)).toEqual([]);
  });

  it("shows the message of a PlainError, Madison's own words", () => {
    const { id, text } = reportError({ where: 'chat', error: new PlainError('Start a new chat.'), text: PLAIN, log: () => {} });
    expect(text).toBe(`Start a new chat. (Error ID: ${id})`);
  });

  it('masks a key that stands at the cut, and whole keys of other providers', () => {
    for (const before of [1_990, 1_960, 15_990]) {
      const line = errorForLog(`${'x '.repeat(before / 2)}${FAKE_SECRETS.providerKey} end`);
      expect(line).not.toContain('sk-ant');
    }
    // What is masked before it brings the cut into the part that is logged.
    const long = `start Bearer ${'a1'.repeat(7_940)} ${FAKE_SECRETS.providerKey} ${'b '.repeat(500)}`;
    expect(errorForLog(long)).toMatch(/^start Bearer \*\*\*/);
    expect(errorForLog(long)).not.toContain('sk-ant');
    // JSON with no spaces keeps its start.
    const json = `{"error":{"message":"boom","list":[${'"item",'.repeat(5_000)}]}}`;
    expect(errorForLog(`Zernio 500: ${json}`)).toMatch(/^Zernio 500: \{"error":\{"message":"boom"/);
    // An address that is cut in its password: the mask needs the `@`, so nothing of it is kept.
    const address = ['postgres:/', '/user:', 'open,sesame,more', '@db.example/x'].join('');
    for (let pad = 30; pad < 60; pad += 1) {
      const line = errorForLog(`start Bearer ${'a1'.repeat(7_940)} ${'b '.repeat(pad)}${address} ${'b '.repeat(500)}`);
      expect(line).not.toMatch(/open|sesame/);
    }
    const key = 'FAKE0'.repeat(6);
    expect(errorForLog(`key gsk_${key} and xai-${key}, from joe%40other.example`)).toBe('key *** and ***, from ***@other.example');
  });

  it('takes out the keys that the caller knows before it cuts, in each cause and also of a very long text', () => {
    // Made up, with no shape that says key.
    const key = 'mesa.lamp.river.cloud';
    const mask = (text: string) => text.replaceAll(key, '***');
    for (const before of [40, 16_000])
      for (let moved = 0; moved <= key.length; moved += 1) {
        const text = `${'x'.repeat(before - moved)} ${key} end`;
        const lines: string[] = [];
        reportError({ where: 'chat', error: new Error('x', { cause: text }), text: PLAIN, log: (line) => lines.push(line), mask });
        for (const line of [errorForLog(text, 40, mask), ...lines]) expect(line).not.toMatch(/mesa|cloud/);
      }
  });

  it('writes one line, whatever the text holds', () => {
    expect(errorForLog('a\r\nerror FAKE2345 forged\u001b[2J\u0085b')).toBe('a error FAKE2345 forged [2J b');
  });

  it('gives another id each time', () => {
    const ids = new Set(Array.from({ length: 200 }, () => reportError({ where: 'x', error: 'x', text: 'x', log: () => {} }).id));
    expect(ids.size).toBe(200);
  });
});

describe('errorForLog', () => {
  it('masks keys, tokens, logins and emails, and keeps the rest', () => {
    const line = errorForLog(new Error(Object.values(FAKE_SECRETS).join(' | ')));
    expect(line).toContain('madison_chat_sessions');
    for (const name of ['providerKey', 'zernioKey', 'bearer', 'email', 'database'] as const) expect(line).not.toContain(FAKE_SECRETS[name]);
    expect(line).not.toContain('fake-pass');
  });

  it('leaves out the values of a failed query', () => {
    const line = errorForLog(new Error('Failed query: select 1 from "t" where a = $1\nparams: A person,their words'));
    expect(line).toMatch(/^Error: Failed query: select 1 from "t" where a = \$1 \[at /);
    expect(line).not.toMatch(/A person|their words/);
  });

  it('reads anything that was thrown', () => {
    const loop: { self?: unknown } = {};
    loop.self = loop;
    expect(errorForLog('a text')).toBe('a text');
    expect(errorForLog({ status: 500 })).toBe('{"status":500}');
    expect(errorForLog(loop)).toBe('[object Object]');
    expect(errorForLog(undefined)).toBe('');
    expect(errorForLog(new Error('x'.repeat(50_000))).length).toBeLessThanOrEqual(4_000);
  });
});

describe('storedErrorText', () => {
  it('shows a stored text of reportError, and the fallback in place of an older one', () => {
    const { text } = reportError({ where: 'x', error: 'x', text: PLAIN, log: () => {} });
    expect(hasErrorId(text)).toBe(true);
    expect(text).toContain(errorIdOf(text)!);
    expect(errorIdOf('Madison stopped.')).toBeNull();
    expect(storedErrorText(text, 'The last run failed.')).toBe(text);
    for (const old of [FAKE_SECRETS.sql, PLAIN, `${text}\nparams: x`])
      expect(storedErrorText(old, 'The last run failed.')).toBe('The last run failed.');
  });
});
