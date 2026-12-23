'use client';

import type { CheckStatus, Problem } from '@madison/core/madison';
import { DrawerBody, DrawerShell } from '@/components/ui/drawer-shell';
import { ProblemDetail } from './ProblemDetail';

/** One problem in full, beside the list it was opened from. */
export function ProblemDrawer({
  problem,
  checks,
  onClose,
}: {
  /** Null while it is closed. */
  problem: Problem | null;
  checks: CheckStatus[];
  onClose: () => void;
}) {
  return (
    <DrawerShell
      open={problem !== null}
      onOpenChange={(shown) => {
        if (!shown) onClose();
      }}
      size="lg"
      title="Problem"
      description={<span className="sr-only">What happened, what Madison makes of it and the fix she suggests.</span>}
    >
      <DrawerBody>
        {problem ? (
          <ProblemDetail
            key={problem.id}
            problem={problem}
            checkLabel={checks.find((check) => check.key === problem.checkKey)?.label ?? problem.checkKey}
          />
        ) : null}
      </DrawerBody>
    </DrawerShell>
  );
}
