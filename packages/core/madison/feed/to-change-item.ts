import { changeOrigin } from '../classify-change';
import type { ChangeItem, EventRow } from '../types';
import { activityHeadline, changeHeadline, describeChange } from './describe-change';
import { accountTag } from './map-rows';

/** One stored change in words. Its own file: the hosted Worker reads a change too, and it does not reach Zernio's ads reads. */
export function toChangeItem({
  event,
  campaignNames,
  adGroupNames,
}: {
  event: EventRow;
  campaignNames: Map<string, string>;
  adGroupNames: Map<string, string>;
}): ChangeItem[] {
  const change = event.details?.change;
  if (!change) return [];
  const { report, activity } = change;
  return [
    {
      id: event.id,
      platform: accountTag(event.customerId).platform,
      at: event.at.toISOString(),
      actor: event.actor,
      text: activity?.label
        ? activityHeadline({ actor: event.actor, label: activity.label, objectName: activity.objectName })
        : report
          ? `${event.actor ?? 'Someone'}: ${report.lines[0] ?? 'changed the account'}`
          : changeHeadline({ actor: event.actor, operation: change.operation, resourceType: change.resourceType }),
      campaign:
        report?.campaignName ??
        activity?.campaignName ??
        (event.campaignId ? (campaignNames.get(event.campaignId) ?? `Campaign ${event.campaignId}`) : null),
      adGroup:
        report?.adGroupName ??
        activity?.adSetName ??
        (event.adGroupId ? (adGroupNames.get(event.adGroupId) ?? `Ad group ${event.adGroupId}`) : null),
      movesSpend: event.severity === 'warn',
      origin: changeOrigin({ actor: event.actor, client: change.client, automated: activity?.automated }),
      operation: change.operation,
      resourceType: change.resourceType,
      client: change.client,
      fields: describeChange(change),
      notes: report?.lines.slice(1) ?? [],
    },
  ];
}
