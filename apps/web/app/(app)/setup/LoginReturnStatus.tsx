import { ZERNIO_PAGES } from '@madison/core/madison/setup/connect-contract';

import { WaitProblem, WaitStatus } from '@/components/ui/wait-status';

import type { ConnectReturnState } from './use-connect-return';

/** How the login of an ad platform goes, in words: on its row, or on the page while the rows load. `onConnect`: starts the login again. */
export function LoginReturnStatus({ login, onConnect }: { login: ConnectReturnState; onConnect?: () => void }) {
  const { returned, checkAgain } = login;
  if (!returned) return null;
  if (returned.kind === 'checking') return <WaitStatus text={returned.text} />;
  if (returned.kind === 'connected') return <WaitStatus text="Loading your ad accounts…" />;
  return (
    <WaitProblem
      tone={returned.tone}
      onRetry={returned.retry === 'check' ? checkAgain : onConnect}
      way={returned.page && ZERNIO_PAGES[returned.page]}
    >
      {returned.text}
    </WaitProblem>
  );
}
