'use client';

import { type ReactNode, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';

import type { AdsConnection, SetupStatus } from '@madison/core/madison';
import type { ConnectReturn } from '@madison/core/madison/setup/connect-contract';
import type { RulesStatus } from '@madison/core/madison/setup/rules-contract';

import { Button } from '@/components/ui/button';
import ConfirmDialog from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Ellipsis, Plug, Plus, RefreshCw, Repeat, Search, Trash2 } from '@/components/ui/icons';
import { WaitProblem, WaitStatus } from '@/components/ui/wait-status';
import { PlatformTile } from '@/libs/platform-icons';

import { ACCOUNT_DETAILS_KEY } from '../ad-accounts/use-ad-accounts';
import { MADISON_PLATFORM_ICONS, MADISON_PLATFORM_LABELS } from '../platform';
import { useAccessNeed } from '../settings/access-need';
import { AdAccountPicker } from './AdAccountPicker';
import { adsText, FACEBOOK_CHECK, needsLogin, OLD_CONNECTION } from './connection-text';
import { ConnectionRow } from './ConnectionRow';
import { refreshAfterLogin } from './login-opens';
import { LoginReturnStatus } from './LoginReturnStatus';
import { OpenElsewhere } from './OpenElsewhere';
import { useConnectAds, type HoldPage } from './use-connect-ads';
import { type ConnectReturnState, NO_LOGIN } from './use-connect-return';
import { useOtherConnection } from './use-other-connection';
import { RULES_KEY, rulesLine } from './use-rules-status';
import { SETUP_KEY } from './use-setup';
import { useShowProblem } from './use-show-problem';
import { useZernioWay } from './zernio-way';

/**
 * One ad platform, in one state at a time (never two equal buttons):
 * - no login of this platform in Zernio: one main button, "Connect" (the logo and the name of the platform are beside it);
 * - a login, and no ad account chosen: one main button, "Choose ad account", and a small link to connect another login;
 * - an ad account chosen: it is shown (name, id, its state) and a small menu has Change, Connect another account and Remove.
 * A login that ended has "Reconnect" as its one main button. A chosen account whose connection is not in Zernio any more has "Connect": after
 * the login the same ad account is chosen by itself, and "Choose ad account" is in the menu.
 * When another connection in Zernio reaches the chosen account, "Switch connection" takes the place of both.
 * `from` is the page that Zernio sends the person back to. `canChoose` is false while the Zernio key does not work: the row then has no buttons.
 * Every wait and every failure of the row stays on the row: the login that opens, how it ended (`login`), a save.
 * While Zernio has not answered yet (`checking`), the row says so and has no buttons.
 * `rules` is the state of Madison's own rules on the chosen ad account, which the server makes: one line under the row.
 * On the Ad accounts page (`from` is `accounts`) the state always shows, a member sees it too, and Change ad account is a button.
 */
export function ConnectAds({
  connection,
  canRemove,
  canChoose,
  optional = false,
  holdPage,
  from,
  rules = null,
  login = NO_LOGIN,
  facts = null,
  zernioAgain,
}: {
  connection: AdsConnection;
  canRemove: boolean;
  canChoose: boolean;
  /** Another ad platform is set already, so this one is a choice and not a thing to do. */
  optional?: boolean;
  holdPage?: HoldPage;
  from: ConnectReturn;
  rules?: RulesStatus | null;
  /** The way back from the login of an ad platform; the row shows the one of its own platform. */
  login?: ConnectReturnState;
  /** On the Ad accounts page: what Madison knows of the ad account, under the row. */
  facts?: ReactNode;
  /** In the set-up: the button over the ad accounts that connects Zernio again (useZernioWay). */
  zernioAgain?: string;
}) {
  const { platform, state, customerId, checking = false } = connection;
  const onPage = from === 'accounts';
  const router = useRouter();
  const queryClient = useQueryClient();
  const onSaveEnd = (saved: boolean) => {
    // A look during a save that then failed can have seen the account that is gone again, so only a new look may say "complete".
    if (!saved) queryClient.setQueryData<SetupStatus>(SETUP_KEY, (seen) => seen && { ...seen, complete: false, attention: true });
    void queryClient.invalidateQueries({ queryKey: SETUP_KEY });
    // The server starts to make the rules of the new ad account before it answers.
    if (saved) void queryClient.invalidateQueries({ queryKey: RULES_KEY });
    if (saved) void queryClient.invalidateQueries({ queryKey: ACCOUNT_DETAILS_KEY });
    // The layout gives every page the list of ad accounts. Not after a failure: with no connection, Next would leave this
    // page, and the message with it. The login of the other platform can open meanwhile.
    if (saved) refreshAfterLogin(() => router.refresh());
  };
  const label = MADISON_PLATFORM_LABELS[platform];
  const ads = useConnectAds({ platform, from, onSaveEnd, holdPage, hasLogin: !needsLogin(state) });
  const { step, problem, endProblem, cancel, choose, makeUsual, askChange, askRemove, forget } = ads;
  const refused = useZernioWay(problem, zernioAgain);
  const other = useOtherConnection(connection, canChoose);
  const need = useAccessNeed();
  const saysRight = need?.kind === 'right';
  // A login with no result is told where the platform is not connected: with a login of it, or an ad account, the person goes on there.
  const tells = needsLogin(state) || (state === 'unknown' && !checking && customerId === null);
  const told = login.returned ?? login.unfinished ?? null;
  const ofRow = told?.platform !== platform || (told.kind === 'problem' && told.open && !tells) ? null : told;
  // The new login can reach the ad account all the same: then "Switch connection" is the way on, and not one more login.
  const returned = other && ofRow?.kind === 'problem' && ofRow.stillEnded ? null : ofRow;
  const clearReturned = login.clear;
  const row = useRef<HTMLDivElement>(null);
  useShowProblem(row, returned?.kind === 'problem' && returned === login.returned);

  const chosen = customerId !== null;
  const opening = step.kind === 'opening';
  const waits = opening || step.kind === 'saving' || returned?.kind === 'checking';
  // While one login is checked, the other row waits too: the cloud knows one login at a time, and its choice opens a dialog.
  const busy = waits || login.returned?.kind === 'checking';
  /** What the person starts on the row takes the place of its last result; the result of the other platform stays. */
  const takeOver = () => {
    if (told?.platform === platform || told?.platform === null) clearReturned();
  };
  const showAccounts = (same?: () => string | null) => {
    takeOver();
    void ads.showAccounts(same);
  };
  const connect = (again = false) => {
    takeOver();
    void ads.connect(again);
  };

  /** Try again is the same login: a Reconnect stays one, while its account is still chosen. The row's state tells it only where this browser did not start the login. */
  const retryLogin = () => connect(chosen && ((returned?.kind === 'problem' ? returned.again : undefined) ?? state === 'reconnect'));

  // The login worked: the choice of the ad account opens by itself. A new sign-in for an account that is chosen already does not come here.
  const connected = returned?.kind === 'connected' && canChoose ? returned : null;
  const openAccounts = useRef(showAccounts);
  // The account of a connection that was removed comes back with the new login: the person has chosen it already.
  const accountGone = useRef<string | null>(null);
  useEffect(() => {
    openAccounts.current = showAccounts;
    accountGone.current = state === 'not_found' ? customerId : null;
  });
  useEffect(() => {
    // Read when the list is there: the page can still be loading the state of the row now.
    if (connected) openAccounts.current(() => accountGone.current);
  }, [connected]);

  // A failure on the row is over when the platform's state shows it: the login was finished in another tab, or a save with no answer
  // was done. "Not known" says nothing about it.
  const failed = told?.platform === platform && told.kind === 'problem';
  const lastSeen = useRef({ state, customerId });
  useEffect(() => {
    if (state === 'unknown') return;
    const before = lastSeen.current;
    lastSeen.current = { state, customerId };
    if (before.customerId !== customerId) endProblem('account');
    if (needsLogin(before.state) && !needsLogin(state)) {
      endProblem('login');
      if (failed) clearReturned();
    }
  }, [state, customerId, failed, endProblem, clearReturned]);
  const stateText = other ? OLD_CONNECTION : adsText(connection);
  // "Your connection has ended" beside "Connecting your account…" would say the opposite.
  // On the Ad accounts page the pill "Connection ended" says it already.
  const ended = state === 'reconnect' && !other;
  const { facebookCheck } = connection;
  // The bar over the page can say the same step of this platform already.
  const stepIsSaid = need?.kind === 'ads' && need.saysStep && need.platform === platform && need.facebookCheck === facebookCheck;
  const help = [
    onPage && ended ? null : stateText.help,
    ended && canChoose && facebookCheck && !stepIsSaid ? FACEBOOK_CHECK[facebookCheck] : null,
  ];
  const text = { ...stateText, help: waits || returned?.kind === 'connected' ? null : help.filter(Boolean).join(' ') || null };
  // "Not connected", "Not monitored" and "Connection ended" say only what the main button beside them says: no pill then. The Ad accounts
  // page is read for the states, so there only a platform with no login has none.
  const pill = checking ? false : other ? true : onPage ? state !== 'missing' : !(needsLogin(state) || state === 'not_chosen');
  const name = connection.adAccountName ?? connection.name;
  const detail = connection.adAccountName
    ? [customerId, connection.name === connection.adAccountName ? null : connection.name].filter(Boolean).join(' · ')
    : customerId;

  // The one main button of the row, if it has one.
  // `label`: the full name for a screen reader, where the text leaves out what the row shows beside it.
  const opensLogin = needsLogin(state) && !other;
  let main: { text: string; label?: string; icon: ReactNode; run: () => void } | null = null;
  if (other) main = { text: 'Switch connection', label: `Switch connection of ${label}`, icon: <Repeat />, run: () => void choose(other) };
  else if (state === 'missing' || state === 'not_found')
    main = { text: 'Connect', label: `Connect ${label}`, icon: <Plug />, run: () => connect() };
  else if (state === 'reconnect')
    main = { text: 'Reconnect', label: `Reconnect ${label}`, icon: <RefreshCw />, run: () => connect(chosen) };
  else if (!chosen) main = { text: 'Choose ad account', icon: <Search />, run: () => showAccounts() };

  // A login that did not work: the button that started it says Try again, and the notice under it has no second one.
  let retry: (() => void) | null = null;
  if (opensLogin && step.kind === 'idle') {
    if (problem?.overWith === 'login') retry = problem.address ? null : problem.retry;
    else if (!problem && returned?.kind === 'problem') retry = returned.retry === 'check' ? login.checkAgain : retryLogin;
  }
  if (main && retry) main = { text: 'Try again', label: `Try again: connect ${label}`, icon: <RefreshCw />, run: retry };

  // The button that opens the login says so itself; a login from the small link or the menu says it under the row.
  const openingText = 'Connecting…';

  // What the small menu holds: the other things that a person can do with this row.
  const menu: { text: string; icon: ReactNode; run: () => void }[] = [];
  const change =
    chosen && (state !== 'not_found' || other) ? { text: 'Change ad account', icon: <Repeat />, run: () => showAccounts() } : null;
  // Beside Reconnect it stays in the menu: a row has one button that leads on.
  const changeButton = onPage && !main ? change : null;
  if (change && !changeButton) menu.push(change);
  if (other && state === 'reconnect') menu.push({ text: 'Reconnect', icon: <RefreshCw />, run: () => connect(true) });
  const linked = state === 'not_chosen' || (state === 'unknown' && !chosen);
  if (state === 'connected' || state === 'no_access' || state === 'unknown' || (onPage && linked))
    menu.push({ text: 'Connect another account', icon: <Plus />, run: () => connect() });
  if (state === 'not_found' && !other) menu.push({ text: 'Choose ad account', icon: <Search />, run: () => showAccounts() });
  const remove = chosen && canRemove ? { text: 'Remove', icon: <Trash2 />, run: askRemove } : null;

  // With a login and nothing chosen, "Connect another account" is a small link under the text and not a second button. The Ad accounts
  // page has it in the menu.
  const link =
    linked && !onPage && !checking ? (
      <Button type="button" variant="link" size="inline" className="text-sm" disabled={busy} onClick={() => connect()}>
        <Plus />
        Connect another account
      </Button>
    ) : null;

  const actions =
    canChoose && !checking && (main || changeButton || menu.length > 0 || remove) ? (
      // The small menu stays beside its button where the row wraps.
      <div className="flex items-center gap-2">
        {main ? (
          <Button
            type="button"
            size="sm"
            variant={optional ? 'outline' : 'default'}
            disabled={busy}
            loading={opening && opensLogin}
            aria-label={opening && opensLogin ? undefined : main.label}
            onClick={main.run}
          >
            {opening && opensLogin ? null : main.icon}
            {opening && opensLogin ? openingText : main.text}
          </Button>
        ) : null}
        {changeButton ? (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={changeButton.run}>
            {changeButton.icon}
            {changeButton.text}
          </Button>
        ) : null}
        {menu.length > 0 || remove ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="icon-sm" variant="ghost" disabled={busy} aria-label={`More for ${label}`}>
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {menu.map((item) => (
                <DropdownMenuItem key={item.text} onSelect={item.run}>
                  {item.icon}
                  {item.text}
                </DropdownMenuItem>
              ))}
              {remove ? (
                <>
                  {menu.length > 0 ? <DropdownMenuSeparator /> : null}
                  <DropdownMenuItem onSelect={remove.run}>
                    {remove.icon}
                    {remove.text}
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    ) : null;

  const usualOn = rules?.customerId === customerId ? rules?.asks?.usual : null;
  const picking = step.kind === 'accounts' ? step : null;
  const currentName = connection.adAccountName ?? customerId;
  return (
    <>
      <ConnectionRow
        ref={row}
        icon={<PlatformTile platform={MADISON_PLATFORM_ICONS[platform]} />}
        title={label}
        nameFirst={onPage}
        name={name}
        detail={detail}
        text={text}
        pill={pill}
        tight={state === 'missing' && !pill}
        actions={actions}
      >
        {canChoose && link ? link : null}
        {opening ? <WaitStatus text={opensLogin ? undefined : openingText} /> : null}
        {step.kind === 'saving' ? <WaitStatus text="Saving…" /> : null}
        {/* Back from a login that worked, the row has no words of its own until Zernio answers. */}
        {checking && step.kind === 'idle' && !problem && (!returned || (returned.kind === 'connected' && !canChoose)) ? (
          <WaitStatus text="Checking…" slowText="Zernio takes longer than usual to answer." />
        ) : null}
        {step.kind === 'idle' && problem?.address ? (
          <OpenElsewhere address={problem.address} onConnect={canChoose ? problem.retry : undefined}>
            {problem.text}
          </OpenElsewhere>
        ) : null}
        {step.kind === 'idle' && problem && !problem.address ? (
          <WaitProblem onRetry={canChoose && !retry ? problem.retry : undefined} retryText={problem.retryText} way={refused.way}>
            {refused.text}
          </WaitProblem>
        ) : null}
        {/* With no answer of Zernio there is no list to load: the step says so, and the row has no buttons. */}
        {step.kind === 'idle' && !problem && returned && (returned.kind !== 'connected' || canChoose) ? (
          <LoginReturnStatus
            login={login}
            returned={returned}
            onConnect={canChoose ? retryLogin : undefined}
            rowRetries={canChoose && retry !== null}
            zernioAgain={zernioAgain}
          />
        ) : null}
        {facts}
        {/* The Ad accounts page is for the accounts: it tells of the rules only while they are not ready. */}
        {!waits && chosen && rules?.customerId === customerId && !(onPage && rules.state === 'ready' && !rules.told && !rules.asks) ? (
          <p role="status" aria-label={`Alert rules of ${label}`} className="text-sm text-muted-foreground">
            {rulesLine(rules, { saysRight })}
            {rules.asks?.usual && !canChoose ? ' The owner can make them.' : null}
          </p>
        ) : null}
        {!waits && canChoose && customerId !== null && usualOn ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => (takeOver(), void makeUsual({ connectionId: usualOn, customerId }))}
          >
            Make the usual alerts
          </Button>
        ) : null}
      </ConnectionRow>
      {picking ? (
        <AdAccountPicker
          accounts={picking.accounts}
          problem={picking.problem}
          missing={picking.missing}
          afterLogin={picking.afterLogin}
          platformLabel={label}
          currentId={customerId}
          onPick={(account) => (customerId === null || account.customerId === customerId ? void choose(account) : askChange(account))}
          onCancel={cancel}
          onConnect={() => connect()}
          onReload={() => showAccounts()}
        />
      ) : null}
      {step.kind === 'change' ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) cancel();
          }}
          title={`Watch ${step.to.name ?? step.to.customerId} instead of ${currentName}?`}
          description={`Madison stops watching ${currentName}. Its target, limits and competitors are removed from Madison’s settings.`}
          confirmLabel="Change ad account"
          onConfirm={() => void choose(step.to)}
        />
      ) : null}
      <ConfirmDialog
        open={step.kind === 'remove'}
        onOpenChange={(open) => {
          if (!open) cancel();
        }}
        title={`Stop the work on ${customerId}?`}
        description="Madison stops watching this ad account. Its target, limits and competitors are removed from Madison’s settings. The connection in Zernio stays."
        confirmLabel="Remove"
        onConfirm={() => void forget()}
      />
    </>
  );
}
