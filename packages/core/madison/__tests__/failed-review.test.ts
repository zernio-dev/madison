import {
  type ModelErrorKind,
  modelErrorKind,
  type ModelErrorSignal,
  modelErrorText,
  type ModelProviderName,
  reportError,
} from '@madison/errors';
import { describe, expect, it } from 'vitest';
import { MemoryCounterStore } from '../../limits/counters';
import { WorkspaceLimits } from '../../limits/enforce';
import { readCaps } from '../../limits/policy';
import { messageWords } from '../feed/account-message';
import { reviewFailureOf } from '../feed/failed-review';
import { JOB_LIMIT, storedJobError } from '../stored-errors';

const NOW = new Date('2026-12-21T14:20:00.000Z');
const stored = (error: string) => storedJobError({ where: 'test', error, log: () => {} });
const reasonOf = (kind: ModelErrorKind) =>
  reviewFailureOf(`${modelErrorText({ provider: 'gemini', kind, run: 'job' })} (Error ID: ABCDEFGH)`).reason;

describe('why a review failed', () => {
  it('is a pause of the workspace, in the words that the limits really have and in those of an older Madison', async () => {
    const limits = (caps: object) =>
      new WorkspaceLimits({
        workspaceId: 'acme',
        store: new MemoryCounterStore(),
        status: 'active',
        now: () => NOW,
        caps: { ...readCaps({}), ...caps },
      });
    const refusal = async (caps: object) => {
      const verdict = await limits(caps).canStartJob();
      return verdict.ok ? '' : verdict.message;
    };
    const store = new MemoryCounterStore();
    await store.add('acme', 'infraUsd', 50, NOW);
    const month = await new WorkspaceLimits({
      workspaceId: 'acme',
      store,
      status: 'active',
      now: () => NOW,
      caps: readCaps({}),
    }).canStartJob();
    expect(reviewFailureOf(stored(`${JOB_LIMIT}${month.ok ? '' : month.message}`))).toEqual({
      reason: 'own-limit',
      provider: null,
      startsAgain: '2027-01-01T00:00:00.000Z',
    });
    const stop = limits({}).stopMessage('sandboxHoursPerDay');
    expect(reviewFailureOf(stored(`${JOB_LIMIT}${stop}`))).toMatchObject({
      reason: 'own-limit',
      startsAgain: '2026-12-22T00:00:00.000Z',
    });
    const old = 'This workspace reached its limit of 20 jobs a day. It starts again at 2026-12-22 00:00 UTC.';
    expect(reviewFailureOf(stored(`${JOB_LIMIT}${old}`))).toMatchObject({ reason: 'own-limit', startsAgain: '2026-12-22T00:00:00.000Z' });
    // A limit of nothing has no end to name.
    expect(reviewFailureOf(stored(`${JOB_LIMIT}${await refusal({ sandboxHoursPerDay: 0 })}`))).toMatchObject({
      reason: 'own-limit',
      startsAgain: null,
    });
    expect(reviewFailureOf(stored(`${JOB_LIMIT}${limits({}).stopMessage('jobMinutes')}`))).toEqual({ reason: 'time', provider: null });
    expect(reviewFailureOf(stored(`${JOB_LIMIT}This job was stopped after 15 minutes.`))).toEqual({ reason: 'time', provider: null });
  });

  it('is what the provider said', () => {
    for (const kind of ['credit', 'limit', 'request', 'key', 'day', 'overloaded', 'down', 'other'] as const)
      expect(reasonOf(kind)).toBe(kind);
  });

  it('is not known without a text, or with one of another version', () => {
    expect(reviewFailureOf(null)).toEqual({ reason: 'other', provider: null });
    expect(reviewFailureOf('Some older words. (Error ID: ABCDEFGH)')).toEqual({ reason: 'other', provider: null });
  });
});

/** From the answer of the provider to the sentence at the top of Monitoring, through the text that the failed job stores. */
describe('what the page says of a refusal', () => {
  const page = (provider: ModelProviderName, signal: ModelErrorSignal) => {
    const kind = modelErrorKind(signal);
    // The agent adds the error id to its words, and the job stores them with the agent's code before them.
    const words = modelErrorText({ provider, kind, run: 'job' });
    const said = reportError({ where: 'test', error: signal, text: words, log: () => {} }).text;
    const failure = reviewFailureOf(stored(`agent_failed: ${said}`));
    const message = { kind: 'no-review' as const, ...failure, since: NOW.toISOString(), nextAt: null };
    const say = (mayConnect: boolean) =>
      messageWords(message, { platform: 'google', isOnly: true, mayConnect, now: NOW, timeZone: 'UTC' }).title.replace(
        'No daily report today: ',
        '',
      );
    return { kind, owner: say(true), member: say(false) };
  };
  /** The status on its own, as a program gives it, and in the text, as a self-hosted Madison has it. */
  const signals = (status: number, text: string): ModelErrorSignal[] => [
    { status, text },
    { text: `agent run failed: API Error: ${status} ${text}` },
  ];
  const FAULT = /fault in Madison/;

  const CAP = 'billing account has exceeded its monthly spending cap. Please go to AI Studio at https://ai.studio/ to manage your billing.';
  // What Google says before these words is not known, so they must be enough.
  const caps = [CAP, `Your project's ${CAP}`, `You exceeded your quota. Your ${CAP}`].flatMap((message) => [
    message,
    ...['RESOURCE_EXHAUSTED', 'INVALID_ARGUMENT', 'FAILED_PRECONDITION', 'PERMISSION_DENIED'].map((status) =>
      JSON.stringify({ error: { message, status } }),
    ),
  ]);
  it.each([429, 400, 403])('a spending cap that the person set at Google is their billing, with the status %i', (status) => {
    for (const signal of caps.flatMap((text) => signals(status, text)))
      expect(page('gemini', signal), JSON.stringify(signal)).toEqual({
        kind: 'limit',
        owner: 'check your key and billing at Google.',
        member: 'the owner must check the key and billing at Google.',
      });
  });

  it.each<[ModelProviderName, number, string, ModelErrorKind]>([
    ['claude', 400, 'invalid_request_error: Your credit balance is too low to access the Anthropic API. Go to Plans & Billing.', 'credit'],
    ['claude', 400, 'invalid_request_error: You have reached your specified API usage limits.', 'limit'],
    ['claude', 402, 'billing_error: There is an issue with your billing.', 'limit'],
    ['claude', 400, 'invalid_request_error: This organization has been disabled.', 'other'],
    ['claude', 400, 'The requested features are not available for HIPAA-configured organizations: code_execution.', 'feature'],
    ['claude', 403, 'forbidden: Request not allowed', 'limit'],
    ['codex', 429, 'insufficient_quota: You exceeded your current quota, please check your plan and billing details.', 'limit'],
    ['codex', 429, 'insufficient_quota credit_balance_exhausted', 'credit'],
    ['codex', 429, 'billing_not_active: Your account is not active, please check your billing details on our website.', 'limit'],
    ['codex', 400, 'billing_hard_limit_reached: Billing hard limit has been reached', 'limit'],
    ['codex', 403, 'Your organization must be verified to use this feature.', 'limit'],
    ['codex', 403, 'unsupported_country_region_territory: Country, region, or territory not supported', 'place'],
    ['gemini', 403, 'PERMISSION_DENIED: This API method requires billing to be enabled.', 'limit'],
    ['gemini', 429, 'RESOURCE_EXHAUSTED: Your prepayment credits are depleted.', 'credit'],
    ['gemini', 400, 'FAILED_PRECONDITION: User location is not supported for the API use.', 'place'],
  ])('an account that %s refuses is no fault of Madison: %i %s', (provider, usual, text, kind) => {
    for (const signal of signals(usual, text)) expect(page(provider, signal).kind).toBe(kind);
    // A provider can send the same words with another status.
    for (const signal of [400, 402, 403, 429].flatMap((status) => signals(status, text))) {
      const said = page(provider, signal);
      expect(said.kind).not.toBe('request');
      expect(`${said.owner} ${said.member}`).not.toMatch(FAULT);
    }
  });

  it('only a schema that the provider does not take is a fault of Madison', () => {
    for (const text of [
      `invalid_request_error invalid_json_schema: Invalid schema for response_format 'codex_output_schema': In context=('properties','billing')`,
      `invalid_function_parameters: Invalid schema for function 'read_report'`,
    ])
      for (const signal of signals(400, text)) {
        const words = 'this is a fault in Madison.';
        expect(page('codex', signal)).toEqual({ kind: 'request', owner: words, member: words });
      }
    for (const provider of ['claude', 'codex', 'gemini'] as const)
      for (const text of [
        'invalid_request_error: messages: at least one message is required',
        'INVALID_ARGUMENT: Request contains an invalid argument.',
        'INVALID_ARGUMENT: Invalid JSON payload received. Unknown name "x": Cannot find field.',
        'invalid_request_error: Unsupported parameter',
        '',
      ])
        for (const signal of signals(400, text)) {
          const said = page(provider, signal);
          expect(said.kind).toBe('other');
          expect(`${said.owner} ${said.member}`).not.toMatch(FAULT);
        }
  });
});
