'use client';

import { Button } from '@/components/ui/button';
import { WaitStatus } from '@/components/ui/wait-status';
import { ErrorMark } from '@/components/ui/marks';

import { useStop, useStopsRules, WhatIsLeft } from '../rules/StopAutomatic';
import { useRulesOn } from './cloud-keys-api';

const GO_ON = 'Alerts and rules that are on stay on in Zernio.';

/**
 * In the question before Zernio is disconnected, or its key is removed: how many rules go on in Zernio, and the way to stop the ones that change ads without
 * asking, which Madison cannot do any more after that. `ended`: the login ended already, so Madison cannot stop a rule now.
 */
export function RulesStayOn({ ended }: { ended: boolean }) {
  const { data: counted, error, isFetching } = useRulesOn(true);
  const { stop, left } = useStop();
  // Also a stop that the Rules page started.
  const stopping = useStopsRules();
  // After a stop, the count of before it says nothing.
  const data = isFetching && stop.isSuccess ? undefined : counted;
  return (
    <div className="w-full space-y-2 text-sm">
      {isFetching && !data ? <WaitStatus text={`Checking which rules are on… ${GO_ON}`} /> : null}
      {error && !isFetching ? (
        <p className="text-foreground">
          <ErrorMark />
          {`Madison cannot read which rules are on. ${GO_ON}`}
        </p>
      ) : null}
      {data && !error && !data.complete ? (
        <p className="text-foreground">
          <ErrorMark />
          {`Madison cannot read all rules. ${GO_ON}`}
        </p>
      ) : null}
      {data && !error && data.on > 0 ? (
        <p className="text-foreground">
          {`${data.on === 1 ? '1 alert or rule stays' : `${data.on} alerts and rules stay`} on in Zernio.`}
          {data.automatic > 0
            ? ` ${data.on === 1 ? 'It changes your ads by itself' : data.automatic === 1 ? '1 of them changes your ads by itself' : `${data.automatic} of them change your ads by themselves`}.`
            : null}
        </p>
      ) : null}
      <p className="text-foreground">Automatic post boosts in Zernio stay on.</p>
      {left ? (
        <p className="text-foreground">
          <ErrorMark />
          <WhatIsLeft {...left} />
        </p>
      ) : null}
      {stopping || left || (error && !isFetching && !ended) || (data && !error && (data.automatic > 0 || !data.complete)) ? (
        <Button type="button" size="sm" variant="outline" loading={stopping} onClick={() => stop.mutate()}>
          {left ? 'Try again' : 'Stop all automatic rules'}
        </Button>
      ) : null}
    </div>
  );
}
