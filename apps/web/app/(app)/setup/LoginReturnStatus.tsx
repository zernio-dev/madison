import { WaitProblem, WaitStatus } from '@/components/ui/wait-status';

import { type ConnectReturnState, forPage } from './use-connect-return';
import { useZernioWay } from './zernio-way';

/**
 * How the login of an ad platform goes, in words: on its row, or on the page while the rows load. `onConnect`: starts the login again.
 * `rowRetries`: the button of the row is Try again, so there is no second one here.
 */
export function LoginReturnStatus({
  login,
  returned = forPage(login.returned),
  onConnect,
  rowRetries = false,
  zernioAgain,
}: {
  login: Pick<ConnectReturnState, 'returned' | 'checkAgain'>;
  returned?: ConnectReturnState['returned'];
  onConnect?: () => void;
  rowRetries?: boolean;
  /** As in ConnectAds. */
  zernioAgain?: string;
}) {
  const { checkAgain } = login;
  const { text, way } = useZernioWay(returned?.kind === 'problem' ? returned : null, zernioAgain);
  if (!returned) return null;
  if (returned.kind === 'checking') return <WaitStatus text={returned.text} />;
  if (returned.kind === 'connected') return <WaitStatus text="Loading your ad accounts…" />;
  return (
    <WaitProblem tone={returned.tone} onRetry={rowRetries ? undefined : returned.retry === 'check' ? checkAgain : onConnect} way={way}>
      {text}
    </WaitProblem>
  );
}
