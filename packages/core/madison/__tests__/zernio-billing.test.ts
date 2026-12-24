import { describe, expect, it } from 'vitest';

import { refusalWordsOf } from '../setup/connect-contract';
import { needsAfterLogin, needsZernio } from '../setup/zernio-billing';

const FREE = 'Your 2 free Zernio accounts are in use. Add a card in Zernio billing to connect more.';
const link = { type: 'create_setup_link', method: 'POST', path: '/v1/billing/payment-methods/setup-link', hint: 'x' };
const dashboard = { type: 'open_dashboard', url: 'https://other.example', hint: 'x' };
const owner = { type: 'ask_billing_manager', roles: ['owner', 'billing_admin'], hint: 'x' };
const free = (over: object = {}) => ({
  paymentReason: 'free_tier_exceeded',
  freeTierAccountLimit: 2,
  currentAccountCount: 2,
  hasPaymentMethod: false,
  canAddCard: true,
  nextAction: dashboard,
  ...over,
});

const CARD = { text: 'Zernio needs a card to connect more accounts. Add one in Zernio billing, then connect again.', page: 'addCard' };

describe('a login that Zernio refuses at its start for its billing', () => {
  const needs = (info: unknown) => needsZernio({ status: 402, code: 'payment_required', info });

  it('names the 2 free accounts only when Zernio says that they are 2 and in use, and this person may add a card', () => {
    expect(needs(free())).toEqual({ text: FREE, page: 'addCard' });
    expect(needs(free({ freeTierAccountLimit: 5 }))).toEqual(CARD);
    expect(needs(free({ freeTierAccountLimit: undefined }))).toEqual(CARD);
    expect(needs(free({ canAddCard: undefined, nextAction: undefined }))).toEqual({ text: FREE, page: 'addCard' });
    for (const paymentReason of ['card_verification_required', 'workspace_billing_required', 'enterprise_required', 'other', undefined])
      expect(needs(free({ paymentReason }))?.text ?? '').not.toContain('free');
  });

  it('opens the card form for a login and for a key, and the billing page when a card is there', () => {
    expect(needs(free({ nextAction: dashboard }))).toEqual({ text: FREE, page: 'addCard' });
    expect(needs(free({ nextAction: link }))).toEqual({ text: FREE, page: 'addCard' });
    expect(needs(free({ hasPaymentMethod: true }))).toMatchObject({ text: expect.not.stringMatching(/card|free/), page: 'billing' });
  });

  it.each([
    ['free_tier_exceeded', { ...free(), canAddCard: false, nextAction: owner }, /^The 2 free Zernio accounts are in use\. Ask the owner/],
    [
      'free_tier_exceeded with another number',
      { ...free(), canAddCard: false, freeTierAccountLimit: 3 },
      /^Zernio needs a card .* Ask the owner/,
    ],
    ['card_verification_required', { paymentReason: 'card_verification_required', canAddCard: false, nextAction: owner }, /Ask the owner/],
    [
      'workspace_billing_required',
      { paymentReason: 'workspace_billing_required', nextAction: owner },
      /has no billing yet\. Ask the owner/,
    ],
  ])('sends a person who may not change the billing to the owner, with no page: %s', (_name, info, text) => {
    expect(needs(info)).toEqual({ text: expect.stringMatching(text) });
  });

  it('has the page of each other reason, and never a link of the answer', () => {
    expect(needs({ paymentReason: 'card_verification_required', canAddCard: true })).toMatchObject({ page: 'cardCheck' });
    expect(needs({ paymentReason: 'workspace_billing_required', nextAction: dashboard })).toEqual({
      text: 'Your Zernio workspace has no billing yet. Set it up in Zernio billing, then connect again.',
      page: 'setUpBilling',
    });
    expect(needs({ paymentReason: 'enterprise_required', dashboardUrl: 'https://other.example' })).toMatchObject({ page: 'contact' });
    expect(needs(undefined)).toMatchObject({ page: 'billing' });
    expect(needsZernio({ status: 403, code: 'forbidden', info: free() })).toBeNull();
  });
});

it('has one sentence for each reason, at the start and after the login', () => {
  for (const reason of ['card_verification_required', 'workspace_billing_required', 'enterprise_required', 'free_tier_exceeded'] as const) {
    const start = needsZernio({ status: 402, code: 'payment_required', info: { paymentReason: reason, canAddCard: true } });
    expect(start).toEqual(needsAfterLogin('payment_required', { reason, canAddCard: true }));
    // It says what the person does now.
    expect(start?.text).toMatch(/connect again\.$/);
  }
  const noAds = needsZernio({ status: 403, code: 'ads_addon_required', info: undefined });
  expect(noAds).toEqual(needsAfterLogin('ads_addon_required', {}));
  expect(noAds).toEqual({ text: expect.stringMatching(/no ads in its plan.*use another Zernio workspace\.$/), page: 'billing' });
});

describe('a login that Zernio refuses after it', () => {
  const words = (query: string) => refusalWordsOf(new URLSearchParams(query));

  it('reads words of a fixed list from the address, and nothing else', () => {
    expect(words('error_reason=no_pages_granted')).toEqual({ loginReason: 'no_pages_granted' });
    expect(words('error_reason=Send+your+key')).toEqual({});
    expect(words('reason=free_tier_exceeded&can_add_card=true&dashboard_url=https://evil.example&error_message=x')).toEqual({
      reason: 'free_tier_exceeded',
      canAddCard: true,
    });
    expect(words('reason=workspace_billing_required')).toEqual({ reason: 'workspace_billing_required' });
    expect(words('reason=Send+your+key&can_add_card=yes')).toEqual({});
    expect(words('')).toEqual({});
  });

  it('counts only when Zernio itself says that its billing refused it', () => {
    const said = words('reason=free_tier_exceeded&can_add_card=true');
    expect(needsAfterLogin('google_ads_auth_failed', said)).toBeNull();
    expect(needsAfterLogin(null, said)).toBeNull();
    expect(needsAfterLogin('payment_required', said)).toEqual({
      text: 'Zernio needs a card to connect more accounts. Add one in Zernio billing, then connect again.',
      page: 'addCard',
    });
  });

  it.each([
    ['reason=free_tier_exceeded&can_add_card=false', /needs a card .* Ask the owner/, undefined],
    ['reason=free_tier_exceeded', /needs a card/, 'addCard'],
    ['reason=card_verification_required&can_add_card=true', /needs a card check first\. Do it/, 'cardCheck'],
    ['reason=card_verification_required&can_add_card=false', /needs a card check first\. Ask the owner/, undefined],
    // Zernio does not say here who the person is: the sentence is right for both.
    ['reason=workspace_billing_required', /has no billing yet\. Its owner sets it up/, 'setUpBilling'],
    ['reason=enterprise_required', /contract has no room/, 'contact'],
    ['', /something in its billing first\. Look there/, 'billing'],
    ['can_add_card=false', /something in its billing first\. Ask the owner/, undefined],
  ])('says the way on: %s', (query, text, page) => {
    const needs = needsAfterLogin('payment_required', words(query));
    expect(needs?.text).toMatch(text);
    expect(needs?.page).toBe(page);
    // The number of free accounts is not in this answer.
    expect(needs?.text).not.toMatch(/free|2/);
  });
});
