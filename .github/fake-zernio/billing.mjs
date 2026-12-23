/**
 * The billing of the fake Zernio (server.mjs): a login of an ad platform that it refuses, at its start or after the login. It answers in the shapes of Zernio's API v2, and knows no date: the real Zernio has times in which a new
 * ad account needs no card. No card and no money is anywhere in it.
 *
 * `scenario.billing`: { reason, mayChange, at, freeAccounts? }
 *   reason      'free_tier_exceeded' | 'card_verification_required' | 'workspace_billing_required' | 'enterprise_required'
 *   mayChange   the person may change the billing of the Zernio workspace. False: they must ask its owner.
 *   at          'start' refuses `POST /v2/connections` with a 402. 'return' lets the login open and refuses it after it.
 *   freeAccounts  how many accounts are free (2 when not set).
 */
const BILLING = 'https://zernio.com/dashboard/billing';

const askOwner = { type: 'ask_billing_manager', roles: ['owner', 'billing_admin'], hint: 'Ask workspace owner or billing admin' };
const openDashboard = (url) => ({ type: 'open_dashboard', url, hint: 'Send user to dashboardUrl' });

const REFUSALS = {
  free_tier_exceeded: ({ mayChange, freeAccounts = 2 }) => ({
    message: mayChange
      ? `Add a payment method to connect more than ${freeAccounts} accounts.`
      : `The first ${freeAccounts} accounts are free. To connect more, the workspace owner needs to add a payment method in Billing. Ask them, then try again.`,
    details: {
      dashboardUrl: BILLING,
      canAddCard: mayChange,
      hasPaymentMethod: false,
      freeTierAccountLimit: freeAccounts,
      currentAccountCount: freeAccounts,
      // A login of Madison has no right to move money: Zernio names its billing page, not its link for a card.
      nextAction: mayChange ? openDashboard(BILLING) : askOwner,
    },
  }),
  card_verification_required: ({ mayChange }) => ({
    message: mayChange
      ? 'Your card needs a one-time verification charge before it can be used. Complete it in Billing to connect this account.'
      : 'The card on this workspace needs a one-time verification charge. Ask the workspace owner to complete it in Billing, then try again.',
    details: {
      dashboardUrl: `${BILLING}?verify_card=1`,
      canAddCard: mayChange,
      hasPaymentMethod: true,
      nextAction: mayChange ? openDashboard(`${BILLING}?verify_card=1`) : askOwner,
    },
  }),
  // Zernio does not say `canAddCard` here, and nothing of the person on the way back.
  workspace_billing_required: ({ mayChange }) => ({
    message: mayChange
      ? 'Example workspace has no billing yet. Set up billing for it to connect accounts.'
      : 'Example workspace has no billing yet. Ask its owner to set it up.',
    details: {
      dashboardUrl: `${BILLING}?set_up_billing=1`,
      nextAction: mayChange ? openDashboard(`${BILLING}?set_up_billing=1`) : askOwner,
    },
  }),
  enterprise_required: () => ({
    message: 'You have 2 connected accounts, which reaches the 2-account limit on your contract. Contact us to raise it.',
    details: { dashboardUrl: 'https://zernio.com/enterprise', effectiveAccountLimit: 2, currentAccountCount: 2 },
  }),
};

/** The refusal of `POST /v2/connections`: its sentence and its details. Null: the login opens. */
export function refusedStart(billing) {
  if (billing?.at !== 'start') return null;
  const { message, details } = REFUSALS[billing.reason](billing);
  return { message, details: { paymentReason: billing.reason, ...details } };
}

/**
 * The refusal after the login: the connection has the code, and Zernio's sentence for a workspace with no billing; the way back has the
 * reason. Null: the login ends well.
 */
export function refusedReturn(billing) {
  if (billing?.at !== 'return') return null;
  const { message, details } = REFUSALS[billing.reason](billing);
  const { dashboardUrl, canAddCard } = details;
  const noBilling = billing.reason === 'workspace_billing_required';
  return {
    error: { code: 'payment_required', message: noBilling ? message : 'payment_required' },
    params: {
      error: 'payment_required',
      reason: billing.reason,
      ...(noBilling ? { error_message: message } : { dashboard_url: dashboardUrl }),
      ...(canAddCard === undefined ? {} : { can_add_card: String(canAddCard) }),
    },
  };
}
