'use client';

import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import type { SetupAnswer, ZernioKeyStatus } from '@madison/core/madison';
import { PROVIDER_LABELS } from '@madison/core/madison/providers/providers';

import { Button } from '@/components/ui/button';
import { ZernioMark } from '@/components/shell/ZernioLogo';
import { KeyRound } from '@/components/ui/icons';
import { PlatformTile } from '@/libs/platform-icons';

import { codexLoginOf, type CodexUses } from '../model-provider/codex-login';
import { MODEL_KEY, type ModelStatus, providerState } from '../model-provider/model-api';
import { useModelPanel } from '../model-provider/ModelProviderPanel';
import { ConnectionRow } from '../setup/ConnectionRow';
import { claudeText, codexText, describeKey, type StateText } from '../setup/connection-text';
import { useZernioKeyChange, ZernioKeyForm } from '../setup/ZernioKey';
import { ProviderTile, useOpenFocus } from './CloudKeyRow';
import { KEY_TEXT } from './connection-states';
import { Problem } from './Problem';

/**
 * Settings is in black and white. The forms of the model and of the Claude login are the ones of the set-up, which has a few colours, so
 * inside the rows of Settings the colours with a meaning are the ones of the text.
 */
export const BLACK_AND_WHITE = {
  '--danger': 'var(--foreground)',
  '--danger-subtle': 'var(--neutral-fill)',
  '--danger-border': 'var(--border)',
  // Under white text, also in the dark look.
  '--danger-solid': '0 0% 32%',
  '--warning': 'var(--foreground)',
  '--warning-subtle': 'var(--neutral-fill)',
  '--warning-border': 'var(--border)',
  '--success': 'var(--foreground)',
  '--success-subtle': 'var(--neutral-fill)',
  '--success-border': 'var(--border)',
  '--info': 'var(--foreground)',
  '--info-subtle': 'var(--neutral-fill)',
  '--info-border': 'var(--border)',
} as CSSProperties;

type Runtime = 'claude' | 'codex' | 'gemini';
const NOT_KNOWN: StateText = { label: 'Not known', variant: 'neutral', help: null };

/** Claude runs on an API key, or needs another one: the row of its login is the one of the key. */
export const runsOnKey = (login: SetupAnswer['claude']) => login?.kind === 'api_key' && login.loginSource !== null;

/** The state of Claude's login. An API key is no login: it is only saved, and nobody checked that it works now. */
function ownClaudeText(setup: Pick<SetupAnswer, 'claude' | 'agentDown' | 'model'>): StateText {
  const text = claudeText(setup);
  if (!runsOnKey(setup.claude)) return text;
  if (text.variant === 'warning') return { ...text, label: 'Key refused' };
  if (text.variant !== 'success') return text;
  return { ...text, label: setup.claude?.loginSource === 'settings' ? 'Set in .env' : 'Key saved' };
}

const SAVED: StateText = { label: 'Key saved', variant: 'success', help: null };
const NOT_TAKEN: StateText = { label: 'Not in use', variant: 'warning', help: "Madison's agent does not have this key yet." };
const IN_ENV: StateText = { label: 'Set in .env', variant: 'success', help: null };
type Login = { title: string; text: StateText };

const CODEX_TITLES: Record<CodexUses, string> = {
  openai: 'OpenAI API key',
  endpoint: 'Endpoint key',
  chatgpt: 'ChatGPT login',
  codex_login: 'Codex login',
  unknown: 'OpenAI login',
};

/**
 * What OpenAI or Gemini runs on, or would run on once it is started: its key or its login, and its state. A key is only saved: nobody
 * checked that it works now. `silent`: the agent gives no answer, so only what Madison itself keeps is known, and what was refused before.
 * `fields`: the fields of this login are under the row, so the row can say to use them. `needed`: the agent says that it has no key.
 */
function otherLogin(
  status: ModelStatus,
  provider: 'codex' | 'gemini',
  { silent, fields, needed }: { silent: boolean; fields: boolean; needed: boolean },
): Login {
  const keyText = (name: 'openai' | 'gemini' | 'endpoint', inEnv: boolean): StateText => {
    if (inEnv) return silent ? NOT_KNOWN : IN_ENV;
    const { source } = status.keys[name];
    if (source === 'stored') return needed ? NOT_TAKEN : SAVED;
    // The field under it says what to do.
    if (source === 'unreadable') return { ...KEY_TEXT.unreadable, help: null };
    return silent ? NOT_KNOWN : KEY_TEXT.none;
  };
  if (provider === 'gemini') return { title: 'Gemini API key', text: keyText('gemini', Boolean(status.agent?.keysInSettings.gemini)) };
  const { uses, envKey, keyRefused, loginKeyRefused, endpointKeyless } = codexLoginOf(status);
  const title = CODEX_TITLES[uses];
  const wrong = (refused: 'key' | 'login' | 'login_key' | null): Login => {
    const { label, variant, line } = codexText({
      runtime: 'codex',
      needed: true,
      signedIn: false,
      how: refused === 'key' ? (envKey ? 'settings_key' : 'app_key') : null,
      ...(refused ? { refused } : { endpointKeyMissing: true }),
      ...(uses === 'endpoint' ? { endpoint: true } : {}),
    });
    return {
      title,
      text: {
        label,
        variant,
        help: fields || (refused === 'key' && envKey) ? (line?.replaceAll('in the panel above', 'below') ?? null) : null,
      },
    };
  };
  if (keyRefused) return wrong('key');
  switch (uses) {
    case 'chatgpt':
      if (status.codexLogin === 'refused') return wrong('login');
      return { title, text: silent ? NOT_KNOWN : { label: 'Logged in', variant: 'success', help: null } };
    case 'codex_login':
      if (loginKeyRefused) return wrong('login_key');
      return { title, text: silent ? NOT_KNOWN : SAVED };
    case 'endpoint':
      if (endpointKeyless && (!silent || status.codexSendsNoKey) && status.keys.endpoint.source !== 'unreadable') return wrong(null);
      return { title, text: keyText('endpoint', envKey) };
    case 'openai': {
      const known = status.codexLogin !== null && status.codexLogin !== 'unknown';
      const text = keyText('openai', envKey);
      // With no key, only a clear answer about the login of Codex says that something is missing.
      return { title, text: text === KEY_TEXT.none && !known ? NOT_KNOWN : text };
    }
    case 'unknown':
      return { title, text: NOT_KNOWN };
  }
}

/**
 * The model that a self-hosted Madison runs on, in Settings: a row for the provider and the model, and a row for each key or login, which
 * alone says its state. "Change" opens the choice of the model under its row. It is open by itself while the chosen provider does not run,
 * to say why. `children`: the login of Claude, which has its row whatever runs.
 * `runs`: null while the agent never answered, so the row names the provider that was chosen.
 * The rows keep their place when another provider starts to run: a login that is open there, and a key that is typed, stay.
 */
export function OwnModel({
  runs: known,
  claudeOnKey,
  setup,
  children,
}: {
  runs: Runtime | null;
  /** The login that `children` is for is an API key: the row names it, and `children` does not. */
  claudeOnKey: boolean;
  setup: SetupAnswer;
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const { model: status, silent: noAnswer, instead, choice, login } = useModelPanel({ inRow: true });
  const runs = known ?? status?.choice.provider ?? 'claude';
  // The agent came back, runs another provider, or says something else of its login: what it says of its model is read again.
  const agentNow = setup.agentDown ? null : JSON.stringify(setup.model ?? 'claude');
  const agentBefore = useRef(agentNow);
  useEffect(() => {
    if (agentBefore.current === agentNow) return;
    agentBefore.current = agentNow;
    if (agentNow) void queryClient.invalidateQueries({ queryKey: MODEL_KEY });
  }, [agentNow, queryClient]);
  const [open, setOpen] = useState(false);
  const state = status ? providerState(status) : null;
  const saysWhy = state !== null && Boolean(status?.agent) && !noAnswer && state.chosen !== state.running;
  // Once open it stays, also after the step is done: what the save says is in it.
  if (saysWhy && !open) setOpen(true);
  const chosenHere = status?.choice.provider === runs ? status.choice.model : null;
  // The agent names the model of the chosen provider, which is another one while Claude stands in for it.
  const id = status?.agent?.modelFrom === 'settings' && status.agent.chosen === runs ? status.agent.model : chosenHere;
  const chosen = state?.chosen ?? runs;
  // The one that runs, and the one that was chosen and does not run yet, whose fields are there.
  const others = [...new Set([runs, chosen])].filter((provider) => provider !== 'claude');
  const silent = setup.agentDown || noAnswer;
  // The agent has no key, while Madison can keep one that it did not take yet.
  const hasNoKey = { codex: status?.codexSendsNoKey === true, gemini: status?.geminiSendsNoKey === true };
  return (
    <>
      <div>
        <ConnectionRow
          icon={<ProviderTile provider={runs} />}
          title={PROVIDER_LABELS[runs]}
          label="Model in use"
          tight
          // With no answer of the agent nobody knows whether its settings name a model.
          detail={id ?? (status?.agent ? 'Default model' : null)}
          // No key says this: the agent itself does not answer.
          text={setup.agentDown ? claudeText(setup) : null}
          actions={
            saysWhy ? null : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-expanded={open}
                aria-label={open ? 'Close the model' : 'Change the model'}
                onClick={() => setOpen(!open)}
              >
                {open ? 'Close' : 'Change'}
              </Button>
            )
          }
        />
        {open ? (
          <div className="space-y-3 px-4 pb-3" role="group" aria-label="Model provider">
            {instead ?? choice}
          </div>
        ) : null}
      </div>
      {others.map((provider) => {
        const row = status ? otherLogin(status, provider, { silent, fields: provider === chosen, needed: hasNoKey[provider] }) : null;
        return (
          <ConnectionRow
            key={provider}
            tight
            icon={<ProviderTile provider={provider} />}
            title={row?.title ?? `${PROVIDER_LABELS[provider]} login`}
            label={`${PROVIDER_LABELS[provider]} login`}
            text={row?.text ?? null}
          >
            {/* What the page could not read is said once: under the model while its choice is open. */}
            {instead ? (open ? null : instead) : provider === chosen ? login : null}
          </ConnectionRow>
        );
      })}
      <ConnectionRow
        key="claude"
        tight
        icon={<ProviderTile provider="claude" />}
        title={claudeOnKey ? 'Anthropic API key' : 'Claude login'}
        label="Claude login"
        text={setup.agentDown ? NOT_KNOWN : ownClaudeText(setup)}
      >
        {children}
      </ConnectionRow>
    </>
  );
}

/**
 * What a self-hosted Madison uses for Zernio, in Settings: the owner's Zernio login or an API key, its state, and the way to change it.
 * The one next step comes first: to log in, to connect again, or a key in place of a refused one.
 */
export function OwnZernioRow({ status, text }: { status: ZernioKeyStatus | null; text: StateText }) {
  // One read with no answer about the key takes no open field away.
  const [last, setLast] = useState(status);
  if (status && status !== last) setLast(status);
  const known = status ?? last;
  return known ? <ZernioWays status={known} text={text} /> : <ZernioState status={null} text={text} />;
}

function ZernioState({
  status,
  text,
  actions,
  children,
}: {
  status: ZernioKeyStatus | null;
  text: StateText;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <ConnectionRow
      icon={<PlatformTile platform="zernio" glyph={ZernioMark} />}
      title="Zernio"
      detail={describeKey(status)}
      // The pill says the state, and the button beside it what to do.
      text={status?.source === 'reconnect' ? { ...text, label: 'Connection ended' } : text}
      actions={actions}
    >
      {children}
    </ConnectionRow>
  );
}

function ZernioWays({ status, text }: { status: ZernioKeyStatus; text: StateText }) {
  const { problem, save, connect, words, fixed, typing, busy, leaving, startTyping, cancel } = useZernioKeyChange(status, 'settings');
  const stored = status.source === 'stored';
  // What is in use works, so another login is only a way that is there.
  const works = stored || status.source === 'login';
  const { part: field, button: keyButton } = useOpenFocus<HTMLInputElement>(typing && !fixed);
  const key = (
    <Button
      ref={keyButton}
      key="key"
      type="button"
      size="sm"
      variant={stored || !words ? 'outline' : 'ghost'}
      disabled={leaving}
      onClick={startTyping}
    >
      <KeyRound />
      {stored ? 'Change' : 'Use an API key'}
    </Button>
  );
  const login = words ? (
    <Button key="login" type="button" size="sm" variant={works ? 'ghost' : 'outline'} loading={leaving} onClick={() => void connect()}>
      {words}
    </Button>
  ) : null;
  return (
    <ZernioState status={status} text={text} actions={fixed || typing ? null : stored ? [key, login] : [login, key]}>
      {problem ? <Problem>{problem}</Problem> : null}
      {typing && !fixed ? <ZernioKeyForm inputRef={field} save={save} cancel={cancel} busy={busy} /> : null}
    </ZernioState>
  );
}
