import { z } from 'zod';
import type { ZernioApiError } from '../../zernio-api';
import type { PaymentWords, ZernioPage } from './connect-contract';

// What a person does when Zernio wants something in its billing before it connects an ad platform. Zernio says it in two places: in the
// answer of the start (`needsZernio`), and after the login on the ad platform's page (`needsAfterLogin`). Only Zernio's codes and
// fields decide, never its text. A person who may not change the billing gets no button to it: they ask the owner. The button opens
// Zernio billing beside Madison: Zernio's own link for a card needs the right to move money, which Madison does not ask for.

const paymentSchema = z.object({
  paymentReason: z.string().optional().catch(undefined),
  canAddCard: z.boolean().optional().catch(undefined),
  hasPaymentMethod: z.boolean().optional().catch(undefined),
  freeTierAccountLimit: z.number().optional().catch(undefined),
  nextAction: z.object({ type: z.string() }).optional().catch(undefined),
});

const ASK_OWNER = 'Ask the owner of your Zernio workspace to';

const cardCheck = (asksOwner: boolean): { text: string; page?: ZernioPage } =>
  asksOwner
    ? { text: `Zernio needs a card check first. ${ASK_OWNER} do it in Zernio billing, then connect again.` }
    : { text: 'Zernio needs a card check first. Do it in Zernio billing, then connect again.', page: 'cardCheck' };

/**
 * A refusal that stays until the person changes something in their own Zernio: the page of Zernio for it, and the sentence where Madison
 * has a better one than Zernio. Null for every other refusal.
 */
export function needsZernio({ code, info }: ZernioApiError['details']): { text?: string; page?: ZernioPage } | null {
  if (code === 'ads_addon_required') return { page: 'billing' };
  if (code !== 'payment_required') return null;
  const { paymentReason, canAddCard, hasPaymentMethod, freeTierAccountLimit, nextAction } = paymentSchema.safeParse(info).data ?? {};
  const asksOwner = canAddCard === false || nextAction?.type === 'ask_billing_manager';
  switch (paymentReason) {
    case 'card_verification_required':
      return cardCheck(asksOwner);
    case 'workspace_billing_required':
      return asksOwner
        ? { text: `Your Zernio workspace has no billing yet. ${ASK_OWNER} set it up in Zernio billing, then connect again.` }
        : { page: 'setUpBilling' };
    case 'enterprise_required':
      return { page: 'contact' };
    case 'free_tier_exceeded': {
      // Zernio says how many are free: for another number its own sentence is the right one.
      const two = freeTierAccountLimit === 2;
      if (asksOwner)
        return {
          text: `${two ? 'The 2 free Zernio accounts are in use.' : 'Zernio needs a card to connect more accounts.'} ${ASK_OWNER} add a card in Zernio billing, then connect again.`,
        };
      if (hasPaymentMethod) return { page: 'billing' };
      return {
        ...(two && canAddCard ? { text: 'Your 2 free Zernio accounts are in use. Add a card in Zernio billing to connect more.' } : {}),
        page: 'addCard',
      };
    }
    default:
      return asksOwner ? {} : { page: 'billing' };
  }
}

/**
 * The same after the login: the code is on Zernio's connection, and the person's way back brings the reason (`PaymentWords`). Without
 * `text`, the sentence is Zernio's. Null: the login failed for another reason.
 */
export function needsAfterLogin(
  code: string | null | undefined,
  { reason, canAddCard }: PaymentWords,
): { text?: string; page?: ZernioPage } | null {
  if (code === 'ads_addon_required') return { page: 'billing' };
  if (code !== 'payment_required') return null;
  const asksOwner = canAddCard === false;
  switch (reason) {
    case 'card_verification_required':
      return cardCheck(asksOwner);
    case 'workspace_billing_required':
      // Zernio does not say here whether this person may do it.
      return {
        text: 'Your Zernio workspace has no billing yet. Its owner sets it up in Zernio billing. Then connect again.',
        page: 'setUpBilling',
      };
    case 'enterprise_required':
      return { text: 'Your Zernio contract has no room for more accounts.', page: 'contact' };
    case 'free_tier_exceeded':
      return asksOwner
        ? { text: `Zernio needs a card to connect more accounts. ${ASK_OWNER} add one in Zernio billing, then connect again.` }
        : {
            text: 'Zernio needs a card to connect more accounts. Add one in Zernio billing, then connect again.',
            page: 'addCard',
          };
    default:
      return asksOwner
        ? { text: `Zernio needs something in its billing first. ${ASK_OWNER} look there, then connect again.` }
        : { text: 'Zernio needs something in its billing first. Look there, then connect again.', page: 'billing' };
  }
}
