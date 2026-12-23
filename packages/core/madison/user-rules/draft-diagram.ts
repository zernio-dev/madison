import { changeSteps, fieldsOf } from './automation-body';
import type { RuleDraft } from './contract';
import { diagramOf, type RuleDiagram } from './rule-diagram';

/**
 * A rule that the form holds, drawn as the Rules page draws a saved one: the preview of the form. It is the body that a save would
 * send, so the preview and the saved rule cannot say different things. Client-safe: it reads no key and no database. A rule that asks
 * first has no name for its approver yet (Zernio asks the owner of the key), so the box says only that it asks.
 */
export function diagramOfDraft(draft: RuleDraft): RuleDiagram {
  const steps = draft.change ? changeSteps({ change: draft.change, approver: null, current: null }) : [{ type: 'notify.send' }];
  const body = fieldsOf({ draft, account: { customerId: draft.customerId, socialAccountId: '' }, steps: draft.change ? steps : null });
  // Drawn as on: the preview shows what the rule does, and its switch on the page says whether it runs.
  return diagramOf({ ...body, status: 'active', steps });
}
