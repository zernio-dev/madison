import { z } from 'zod';
import type { ZernioApiError } from '../../zernio-api';
import type { RefusalWords, ZernioPage } from './connect-contract';

// What a person does when Zernio wants something in its billing before it connects an ad platform. Zernio says it in two places: in the
// answer of the start (`needsZernio`), and after the login on the ad platform's page (`needsAfterLogin`). Both take their sentence from
// `billingNeed`. Only Zernio's codes and fields decide, never its text, which no person reads. A person who may not change the billing gets
// no button to it: they ask the owner. The button opens Zernio billing beside Madison: Zernio's own link for a card needs the right to
// move money, which Madison does not ask for.

const paymentSchema = z.object({
  paymentReason: z.string().optional().catch(undefined),
  canAddCard: z.boolean().optional().catch(undefined),
  hasPaymentMethod: z.boolean().optional().catch(undefined),
  freeTierAccountLimit: z.number().optional().catch(undefined),
  nextAction: z.object({ type: z.string() }).optional().catch(undefined),
});

export interface BillingNeed {
  text: string;
  page?: ZernioPage;
}

const ASK_OWNER = 'Ask the owner of your Zernio workspace to';

/**
 * `reason`: Zernio's word for what is missing. `asksOwner`: this person may not change the billing. `maySetUp`: Zernio says that this
 * person may set up the billing.
 */
function billingNeed(
  reason: string | undefined,
  { asksOwner, onlyCard, maySetUp = false }: { asksOwner: boolean; onlyCard: boolean; maySetUp?: boolean },
): BillingNeed {
  switch (reason) {
    case 'card_verification_required':
      return asksOwner
        ? { text: `Zernio needs a card check first. ${ASK_OWNER} do it in Zernio billing, then connect again.` }
        : { text: 'Zernio needs a card check first. Do it in Zernio billing, then connect again.', page: 'cardCheck' };
    case 'workspace_billing_required':
      return asksOwner
        ? { text: `Your Zernio workspace has no billing yet. ${ASK_OWNER} set it up in Zernio billing, then connect again.` }
        : {
            // After the login, Zernio does not say whether this person may do it.
            text: maySetUp
              ? 'Your Zernio workspace has no billing yet. Set it up in Zernio billing, then connect again.'
              : 'Your Zernio workspace has no billing yet. Its owner sets it up in Zernio billing. Then connect again.',
            page: 'setUpBilling',
          };
    case 'enterprise_required':
      return {
        text: 'Your Zernio contract has no room for more accounts. Contact Zernio to add more, then connect again.',
        page: 'contact',
      };
    case 'free_tier_exceeded':
      if (!onlyCard) break;
      return asksOwner
        ? { text: `Zernio needs a card to connect more accounts. ${ASK_OWNER} add one in Zernio billing, then connect again.` }
        : { text: 'Zernio needs a card to connect more accounts. Add one in Zernio billing, then connect again.', page: 'addCard' };
  }
  return asksOwner
    ? { text: `Zernio needs something in its billing first. ${ASK_OWNER} look there, then connect again.` }
    : { text: 'Zernio needs something in its billing first. Look there, then connect again.', page: 'billing' };
}

/** Zernio has two plans without ads, and only one of them can get ads in its billing. */
const NO_ADS_IN_PLAN: BillingNeed = {
  text: 'This Zernio workspace has no ads in its plan. Change the plan in Zernio billing, or use another Zernio workspace.',
  page: 'billing',
};

/**
 * A refusal that stays until the person changes something in their own Zernio: the sentence, and the page of Zernio for it. Null for every
 * other refusal.
 */
export function needsZernio({ code, info }: ZernioApiError['details']): BillingNeed | null {
  if (code === 'ads_addon_required') return NO_ADS_IN_PLAN;
  if (code !== 'payment_required') return null;
  const { paymentReason, canAddCard, hasPaymentMethod, freeTierAccountLimit, nextAction } = paymentSchema.safeParse(info).data ?? {};
  const asksOwner = canAddCard === false || nextAction?.type === 'ask_billing_manager';
  if (paymentReason === 'free_tier_exceeded' && freeTierAccountLimit === 2 && !hasPaymentMethod)
    return asksOwner
      ? { text: `The 2 free Zernio accounts are in use. ${ASK_OWNER} add a card in Zernio billing, then connect again.` }
      : { text: 'Your 2 free Zernio accounts are in use. Add a card in Zernio billing to connect more.', page: 'addCard' };
  return billingNeed(paymentReason, { asksOwner, onlyCard: !hasPaymentMethod, maySetUp: nextAction?.type === 'open_dashboard' });
}

/**
 * The same after the login: the code is on Zernio's connection, and the person's way back brings the reason (`RefusalWords`). Null: the
 * login failed for another reason.
 */
export function needsAfterLogin(code: string | null | undefined, { reason, canAddCard }: RefusalWords): BillingNeed | null {
  if (code === 'ads_addon_required') return NO_ADS_IN_PLAN;
  if (code !== 'payment_required') return null;
  return billingNeed(reason, { asksOwner: canAddCard === false, onlyCard: true });
}
