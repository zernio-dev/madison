import { logger } from '../../logger';

// The order to make Madison's alerts on an ad account now. In the cloud the web app is a Worker, which has 30 seconds after an answer: too
// few for some twenty calls to Zernio one after the other. The consumer of the checks' queue has minutes (apps/scheduler/src/cloud).

/** What a person's press asks for besides the alerts. */
export interface RulesFollowUp {
  /** The ad account is new here: alerts from before can have older settings (check-settings.ts › lookForAlertsBehind). */
  isNew?: boolean;
  /** One hourly check then reads the new alerts (rules-order.ts › checkNewRules). */
  check?: boolean;
}

/**
 * One order, in the shape that the consumer checks (apps/scheduler/src/cloud/queue.ts › rulesMessageSchema). It names no connection: the
 * consumer reads the settings of then, so new alerts are made on the connection that the person chose last. Alerts that Madison knows
 * already stay where they are.
 */
export interface RulesOrder extends Required<RulesFollowUp> {
  v: 1;
  make: 'rules';
  workspaceId: string;
  customerId: string;
  /** When the person pressed. */
  at: string;
  /** The person picked the ad account in the list: Madison first takes the rules that are there as its own. */
  picked: boolean;
  /** The login where they pressed the button for the usual alerts. An order that comes late never answers for the login of then. */
  usualOn: string | null;
}
type SendRulesOrder = (order: RulesOrder) => Promise<void>;

let send: SendRulesOrder | null = null;
/** For the web app's entry point in the cloud only, with the Worker's queue binding. */
export function setCloudRulesQueue(queue: SendRulesOrder | null): void {
  send = queue;
}
export const hasRulesQueue = (): boolean => send !== null;

/** False when nothing is on the queue: the caller then makes the alerts itself. */
export async function orderRules(order: RulesOrder): Promise<boolean> {
  if (!send) return false;
  try {
    await send(order);
    return true;
  } catch (error) {
    logger.warn('[setup] the order to make the alerts did not reach the queue: this process makes them', {
      customerId: order.customerId,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}
