'use client';

import type { FeedResponse } from '@madison/core/madison';
import { DrawerBody, DrawerShell } from '@/components/ui/drawer-shell';
import { CampaignDetailPanel } from './CampaignDetail';

/** What Madison and staff wrote about one campaign, opened from wherever the campaign is named. The numbers live in the ads dashboard. */
export function CampaignSheet({
  data,
  campaignId,
  onClose,
  onOpenSignals,
}: {
  data: FeedResponse;
  campaignId: string | null;
  onClose: () => void;
  onOpenSignals: (campaignId: string) => void;
}) {
  return (
    <DrawerShell
      open={campaignId !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="lg"
      title="Campaign details"
      description={<span className="sr-only">Notes, open signals and what Madison said about this campaign.</span>}
    >
      <DrawerBody>
        {campaignId ? (
          <CampaignDetailPanel
            key={campaignId}
            campaignId={campaignId}
            checks={data.status.checks}
            onOpenSignals={() => onOpenSignals(campaignId)}
            onClose={onClose}
          />
        ) : null}
      </DrawerBody>
    </DrawerShell>
  );
}
