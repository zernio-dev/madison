'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import type { AdsConnection, SetupAnswer } from '@madison/core/madison';
import type { MadisonPlatform } from '@madison/core/madison/config';

import { ClaudeLogo } from '@/components/shell/AgentLogo';
import { Card } from '@/components/ui/card';
import { PlatformTile } from '@/libs/platform-icons';

import { ANTHROPIC_KEY_KEY } from '../claude-login/anthropic-key-api';
import { AnthropicKeyPanel } from '../claude-login/AnthropicKeyPanel';
import { ClaudeSignInRow } from '../claude-login/ClaudeSignIn';
import { signInOf } from '../claude-login/sign-in-steps';
import { ModelProviderPanel } from '../model-provider/ModelProviderPanel';
import { claudeText, codexText, describeKey, zernioText } from './connection-text';
import { useCloudKeys } from '../settings/cloud-keys-api';
import { BLACK_AND_WHITE, OwnModel, OwnZernioRow, runsOnKey } from '../settings/OwnRows';
import { ZernioConnectNotice, ZernioWorkspaceRow } from '../settings/ZernioLoginField';
import { CheckAgain, CloudZernioKey } from './CloudSteps';
import { ConnectAds } from './ConnectAds';
import { ConnectionRow } from './ConnectionRow';
import { SetupStep } from './SetupStep';
import { LoginReturnStatus } from './LoginReturnStatus';
import { type ConnectReturnState, NO_LOGIN } from './use-connect-return';
import { useRulesStatus } from './use-rules-status';
import { SETUP_KEY } from './use-setup';
import { CompanyName } from './CompanyName';
import { ZernioKey } from './ZernioKey';
import { ZernioReturn } from './ZernioReturn';

/** A connection that works, or that Madison cannot check right now: one ad platform with this is enough. */
const WORKS = new Set<AdsConnection['state']>(['connected', 'no_access', 'unknown']);

/** The platforms with a chosen ad account that works. */
export const chosenPlatforms = (ads: AdsConnection[]): MadisonPlatform[] =>
  ads.filter(({ customerId, state }) => customerId !== null && WORKS.has(state)).map(({ platform }) => platform);

/** Claude, signed in, on the first-run page: a done row. */
const ClaudeDone = () => <SetupStep title="Claude" state="done" pill={{ label: 'Connected', variant: 'success' }} />;

/** The Codex sign-in of a Codex install, which runs everything on Codex: the row in place of Claude and Claude Code. */
function CodexRow({ model }: { model: Extract<NonNullable<SetupAnswer['model']>, { runtime: 'codex' }> }) {
  // Nothing to say yet: the key field and the ChatGPT sign-in are in the panel above.
  if (model.needed && !model.refused && !model.endpointKeyMissing) return null;
  const text = codexText(model);
  return (
    <SetupStep
      title="OpenAI (Codex)"
      state={model.signedIn ? 'done' : 'current'}
      pill={{ label: text.label, variant: text.variant }}
      line={text.line}
    />
  );
}

/** The Gemini key of a Gemini install, which runs everything on Gemini: the row in place of Claude and Claude Code. */
function GeminiRow({ model }: { model: Extract<NonNullable<SetupAnswer['model']>, { runtime: 'gemini' }> }) {
  // The key field is in the panel above.
  if (!model.signedIn) return null;
  return <SetupStep title="Gemini" state="done" pill={{ label: 'Key set', variant: 'success' }} />;
}

/**
 * Claude Code, which Madison installs and runs itself: its state and version, with nothing for the person to do. Null when the
 * agent service does not say.
 */
function ClaudeCodeRow({ claudeCode }: { claudeCode: SetupAnswer['claudeCode'] }) {
  if (!claudeCode) return null;
  return claudeCode.installed ? (
    <SetupStep
      title="Claude Code"
      state="done"
      pill={{ label: 'Installed', variant: 'success' }}
      line={claudeCode.version ? `Version ${claudeCode.version}` : null}
    />
  ) : (
    <SetupStep
      title="Claude Code"
      state="waiting"
      pill={{ label: 'Not ready', variant: 'warning' }}
      line="Madison installs it when it starts. If this stays, start Madison again."
    />
  );
}

/**
 * The connections with their live state. In Settings of a self-hosted Madison (`guided` off): a row for the model, one for its login or key, and one for Zernio
 * (settings/OwnRows.tsx); the ad accounts have their own page.
 * On the first-run page (`guided`) one part of the story at a time, the key and the ad accounts with 1 and 2 in their markers only (the story says the step): `connect` (the
 * company's name when it is asked, the key and the ad accounts) or `claude` (the model provider, the sign-in, and Claude Code). `onHeld` says whether a
 * save runs or has a result that the person did not read yet. In the cloud (`setup.cloud`) the key and the model are the workspace's,
 * with the fields of Settings; its rows connect an ad platform through Zernio's login too. A platform connected in Zernio itself shows by
 * itself, because the page reads the set-up again (useSetup); only when that fails (`unread`, or no answer of Zernio, also for one platform) there is Check again.
 */
export function Connections({
  setup,
  unread = false,
  onHeld,
  guided = false,
  part,
  login = NO_LOGIN,
}: {
  setup: SetupAnswer;
  /** The last look at the set-up failed, so `setup` is an older one. */
  unread?: boolean;
  onHeld?: (held: boolean) => void;
  guided?: boolean;
  part?: 'connect' | 'claude';
  /** The way back from the login of an ad platform (useConnectReturn), which the page asks about. */
  login?: ConnectReturnState;
}) {
  const [holds, setHolds] = useState(0);
  const holdPage = useCallback(() => {
    setHolds((count) => count + 1);
    return () => setHolds((count) => count - 1);
  }, []);
  const held = holds > 0;
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: SETUP_KEY });
  const { claude, agentDown, agentHasKey, zernio, ads } = setup;
  // Zernio refuses the token of the login: it ended there, and Madison hears of it at the next renewal.
  const zernioKey =
    setup.zernioKey?.source === 'login' && zernio === 'wrong_key' ? { ...setup.zernioKey, source: 'reconnect' as const } : setup.zernioKey;

  const keyWorks = zernio !== 'no_key' && zernio !== 'wrong_key';
  const cloudKeys = useCloudKeys({ enabled: setup.cloud === true });
  const zernioLogin = cloudKeys.data?.zernioLogin;
  const connects = zernioLogin !== undefined;
  const keyText = zernioText(zernio, zernioKey, agentHasKey, { cloud: setup.cloud === true, login: connects });
  // The login of the person connected the workspace: the set-up has nothing to ask or to say about it. Not drawn either while that is
  // not known yet, or it would show for a moment.
  const loginDidIt =
    guided &&
    setup.cloud === true &&
    zernio === 'connected' &&
    !keyText.help &&
    (cloudKeys.isPending || zernioLogin?.state === 'connected');
  const canChoose = zernio === 'connected' || held;
  const rulePlatforms = chosenPlatforms(ads);
  // Done only with an ad account chosen: the rule of the end of the set-up (isSetupComplete) and of the set-up page.
  const adsWork = rulePlatforms.length > 0;
  // The server makes Madison's rules on an ad account that has none when it is chosen, and the scheduler tries again: the page only shows how it goes.
  const { data: rulesStatus } = useRulesStatus(guided && rulePlatforms.length > 0);
  useEffect(() => onHeld?.(held), [onHeld, held]);
  // A step of the story that goes away (another window moved it on) holds nothing any more.
  useEffect(() => () => onHeld?.(false), [onHeld]);
  // A Codex or a Gemini install runs nothing new on Claude: its step shows the Codex sign-in or the Gemini key, not Claude and
  // Claude Code.
  const codex = !agentDown && setup.model?.runtime === 'codex' ? setup.model : null;
  const gemini = !agentDown && setup.model?.runtime === 'gemini' ? setup.model : null;
  const other = codex ?? gemini;
  const claudeNeedsYou = !other && (agentDown || claude?.state !== 'ok');
  // The agent can miss an answer, or start again. The sign-in below stays as it was then: without it, a login that is open ends.
  const nowKnown = guided && other ? null : claude;
  const [lastKnown, setLastKnown] = useState(nowKnown);
  if (!agentDown && lastKnown !== nowKnown) setLastKnown(nowKnown);
  const known = agentDown ? lastKnown : claude;
  const otherNow = other?.runtime ?? null;
  // Undefined: the agent gave no answer since the page opened.
  const [lastOther, setLastOther] = useState(agentDown ? undefined : otherNow);
  if (!agentDown && lastOther !== otherNow) setLastOther(otherNow);
  const otherRuns = agentDown ? lastOther : otherNow;
  const needsSignIn = !other && !agentDown && claude?.state === 'needed';
  // The Anthropic API key can be typed here unless the agent has a Claude login of its own settings (.env), which wins, or of
  // another kind. Docker only: a Madison without Docker has the command of its own setup (sign-in-steps.ts).
  const docker = known?.setup === 'docker';
  const typesKey =
    docker && (known?.loginSource === 'app' || (known?.loginSource === null && (known.kind === null || known.kind === 'api_key')));
  // In Settings a sign-in that is on the page stays while Claude needs it, also when another provider starts to run meanwhile.
  const asksSignIn = typesKey || (!otherRuns && known?.state === 'needed');
  const [keepsSignIn, setKeepsSignIn] = useState(false);
  const keep = !guided && (asksSignIn || keepsSignIn) && known?.state === 'needed';
  if (keep !== keepsSignIn) setKeepsSignIn(keep);
  const showsSignIn = asksSignIn || keep;
  // In Settings, where the agent has a login of its own: a key saved before is shown, so that it can be removed. On the person's
  // subscription, a key can be typed in its place.
  const keyBehindLogin = docker && !guided && known?.loginSource !== undefined && !(showsSignIn && known && signInOf(known).way === 'key');
  // A login that was made in the terminal can take the one of .env out: the page then reads again whether a key can be typed.
  const usedLogin = claude ? `${claude.kind} ${claude.loginSource}` : null;
  const lastLogin = useRef(usedLogin);
  useEffect(() => {
    // No answer of the agent for a moment, as while it starts again, is not another login.
    if (usedLogin === null || lastLogin.current === usedLogin) return;
    if (lastLogin.current !== null) void queryClient.invalidateQueries({ queryKey: ANTHROPIC_KEY_KEY });
    lastLogin.current = usedLogin;
  }, [usedLogin, queryClient]);
  const showsConnect = part === 'connect';
  const showsClaude = part === 'claude';
  const cloud = setup.cloud === true;
  const claudeLogin = (
    <>
      {showsSignIn && known ? (
        <ClaudeSignInRow login={known} follow={needsSignIn} onSignedIn={refresh} titled={guided || !runsOnKey(known)} />
      ) : null}
      {keyBehindLogin ? (
        <AnthropicKeyPanel signedIn={known?.state === 'ok' && known.kind === 'login'} titled={guided || !runsOnKey(known)} />
      ) : null}
    </>
  );

  // Settings of a self-hosted Madison: a row for the model, one for each login or key of a model, and Zernio.
  if (!guided)
    return (
      <div className="divide-y divide-border @container" style={BLACK_AND_WHITE}>
        <div className="px-4 py-3 empty:hidden">
          <ZernioReturn />
        </div>
        <OwnModel runs={otherRuns === undefined ? null : (otherRuns ?? 'claude')} claudeOnKey={runsOnKey(known)} setup={setup}>
          {claudeLogin}
        </OwnModel>
        <OwnZernioRow status={zernioKey} text={keyText} />
      </div>
    );

  return (
    <div className="space-y-3 @container">
      {/* Above the steps: the Zernio step folds once it works. */}
      {showsConnect && connects ? <ZernioConnectNotice inSetup /> : null}
      {showsConnect && setup.company?.asksName ? <CompanyName /> : null}
      {/* Once done, the company and Claude stay on the first-run page as done rows, as the Zernio key does. */}
      {showsConnect && setup.company && !setup.company.asksName && setup.company.name ? (
        <SetupStep title="Your company" state="done" line={setup.company.name} />
      ) : null}
      {/* The provider and the model come first, then the login of what runs: Claude's, Codex's or Gemini's key. */}
      {showsClaude && !cloud ? <ModelProviderPanel /> : null}
      {showsClaude && !cloud && codex ? <CodexRow model={codex} /> : null}
      {showsClaude && !cloud && gemini ? <GeminiRow model={gemini} /> : null}
      {showsClaude && !cloud && !other && !claudeNeedsYou && claude ? <ClaudeDone /> : null}
      {showsClaude && !cloud && !other && !agentDown ? <ClaudeCodeRow claudeCode={setup.claudeCode} /> : null}
      {showsClaude && !cloud && !other && claudeNeedsYou ? (
        <Card padding="none" className="divide-y divide-border">
          <ConnectionRow
            icon={<PlatformTile platform="claude" glyph={ClaudeLogo} />}
            title="Claude"
            text={claudeText({ claude, agentDown, model: setup.model })}
            // The sign-in below says it.
            pill={!needsSignIn}
          >
            {claudeLogin}
          </ConnectionRow>
        </Card>
      ) : null}

      {showsConnect ? (
        <>
          {cloud ? null : <ZernioReturn />}
          {loginDidIt ? null : (
            <SetupStep
              marker={1}
              title={cloud && !connects ? 'Zernio key' : 'Zernio'}
              state={zernio === 'connected' && !keyText.help ? 'done' : 'current'}
              pill={{ label: keyText.label, variant: keyText.variant }}
              line={keyText.help ?? (cloud ? null : describeKey(zernioKey))}
              // A key that works shrinks to its line; one that has something to say stays open.
              open={keyText.help !== null || !keyWorks}
            >
              {cloud ? (
                <CloudZernioKey refused={zernio === 'wrong_key'} />
              ) : zernioKey ? (
                <ZernioKey status={zernioKey} from="setup" />
              ) : null}
            </SetupStep>
          )}

          <SetupStep
            marker={loginDidIt ? 1 : 2}
            title="Choose your ad accounts"
            state={!keyWorks ? 'waiting' : adsWork ? 'done' : 'current'}
            line={keyWorks ? null : cloud && !connects ? 'Add your Zernio key first.' : 'Connect Zernio first.'}
            open={keyWorks || held}
          >
            {loginDidIt && cloudKeys.data?.canChange && zernioLogin?.state === 'connected' ? (
              <ZernioWorkspaceRow login={zernioLogin} mayPick={ads.every(({ customerId }) => customerId === null)} busy={held} />
            ) : null}
            {/* A login that this browser did not start: only Madison's server knows the platform. */}
            {login.returned?.platform === null ? <LoginReturnStatus login={login} /> : null}
            <Card padding="none" className="divide-y divide-border">
              {ads.map((connection) => (
                <ConnectAds
                  key={connection.platform}
                  connection={connection}
                  // The other platform is a choice once one is set.
                  optional={connection.customerId === null && rulePlatforms.length > 0}
                  // A look that Zernio does not answer must not take the row away in the middle of a save.
                  canChoose={canChoose}
                  canRemove={ads.filter(({ customerId }) => customerId !== null).length > 1}
                  holdPage={holdPage}
                  login={login}
                  from="setup"
                  rules={rulesStatus?.find(({ platform }) => platform === connection.platform) ?? null}
                />
              ))}
              {cloud && (unread || zernio === 'unknown' || ads.some(({ state }) => state === 'unknown')) ? (
                <CheckAgain onCheck={() => queryClient.refetchQueries({ queryKey: SETUP_KEY }, { throwOnError: true })} />
              ) : null}
            </Card>
          </SetupStep>
        </>
      ) : null}
    </div>
  );
}
