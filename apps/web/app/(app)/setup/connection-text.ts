import type { AdsConnection, SetupStatus, ZernioKeyStatus, ZernioState } from '@madison/core/madison';
import { ZERNIO_FOR_ALERTS } from '@madison/core/madison/setup/cloud-keys-contract';

import type { PillVariant } from '@/components/ui/status-pill';

import { MADISON_PLATFORM_LABELS } from '../platform';

export interface StateText {
  label: string;
  variant: PillVariant;
  /** What is wrong and what to do; null when nothing is. */
  help: string | null;
}

const ZERNIO_TEXT: Record<ZernioState, StateText> = {
  connected: { label: 'Connected', variant: 'success', help: null },
  no_key: { label: 'No key', variant: 'warning', help: 'Ask whoever runs this Madison to add a Zernio key to its settings.' },
  wrong_key: {
    label: 'Key refused',
    variant: 'danger',
    help: 'Zernio refuses the key in Madison’s settings. Ask whoever runs this Madison to replace it.',
  },
  unknown: { label: 'No answer', variant: 'neutral', help: 'Zernio does not answer. Madison tries again.' },
};
/** Zernio has not answered yet: the rows of the ad platforms say so. */
export const ZERNIO_CHECKING: StateText = { label: 'Checking…', variant: 'neutral', help: null };

/** With a key that a person can type in the page, the help says so in place of the settings. */
export function zernioText(
  state: ZernioState,
  key: ZernioKeyStatus | null = null,
  agentHasKey: boolean | null = null,
  { cloud = false, login = false }: { cloud?: boolean; login?: boolean } = {},
): StateText {
  // Zernio is a connection there (ZernioLoginField): its card says what is wrong.
  if (login && state === 'no_key') return { label: 'Not connected', variant: 'warning', help: null };
  if (login && state === 'wrong_key') return { label: 'Not working', variant: 'danger', help: null };
  // A workspace of the cloud: its owner types the key in the field of the step, and no person runs Madison's settings. A key
  // store that does not work is Madison's fault, for a while.
  if (cloud && state === 'no_key')
    return {
      label: 'No key',
      variant: 'warning',
      help: key && !key.canStore ? 'Madison cannot save keys right now. Try again in a few minutes.' : null,
    };
  if (cloud && state === 'wrong_key') return { label: 'Key refused', variant: 'danger', help: 'Replace it with a key that works.' };
  if (state === 'connected' && agentHasKey === false) {
    return {
      label: 'Not in the chats',
      variant: 'warning',
      help: 'Chats cannot read your ads yet. This can take a few minutes. If it stays so, check Madison’s settings.',
    };
  }
  if (state === 'no_key' && key && !key.canStore) {
    return {
      label: 'No key',
      variant: 'warning',
      help: 'Ask whoever runs this Madison to turn on key storage, or to add the key to its settings.',
    };
  }
  if (!key?.canStore || key.source === 'env') return ZERNIO_TEXT[state];
  if (key.source === 'reconnect' && key.noLogin)
    return {
      label: 'Connection ended',
      variant: 'danger',
      help: 'Use an API key, or take ZERNIO_RULES_API_KEY out of .env and restart Madison (docker compose up -d in its folder) to connect again.',
    };
  if (key.source === 'reconnect')
    return {
      label: 'Reconnect',
      variant: 'danger',
      help: `Your Zernio connection has ended. Connect again: your settings stay. ${ZERNIO_FOR_ALERTS}`,
    };
  // The login is there, and Zernio gives no token for it now.
  if (key.source === 'login' && state === 'no_key') return ZERNIO_TEXT.unknown;
  if (key.needsOldSecret)
    return {
      label: 'Not readable',
      variant: 'danger',
      help: 'MADISON_SECRET_KEY is not the one of before. Put the old one back in .env, or set ZERNIO_API_KEY there. Then restart Madison (docker compose up -d in its folder).',
    };
  if (key.source === 'unreadable')
    return { label: 'Key not readable', variant: 'warning', help: 'Madison cannot read the saved key. Add it again.' };
  if (state === 'no_key') return { label: 'Not connected', variant: 'warning', help: null };
  if (state === 'wrong_key') return { label: 'Key refused', variant: 'danger', help: 'Replace it with a key that works.' };
  return ZERNIO_TEXT[state];
}

/** What this Madison uses for Zernio: the key of its settings, the owner's Zernio login, or a key that they typed. */
export function describeKey(key: ZernioKeyStatus | null): string | null {
  if (key?.source === 'env') return 'Key from Madison’s settings';
  if (key?.source === 'login') return 'Your Zernio login';
  return key?.source === 'stored' ? 'API key' : null;
}

/** The chosen ad account has another connection in Zernio, and Madison is still on the one that ended. */
export const OLD_CONNECTION: StateText = {
  label: 'Old connection',
  variant: 'warning',
  help: 'Madison still uses a connection that has ended. Another one in Zernio reaches this ad account.',
};

export function adsText({ platform, state, issues }: Pick<AdsConnection, 'platform' | 'state' | 'issues'>): StateText {
  switch (state) {
    case 'connected':
      return issues.length > 0
        ? { label: 'Needs attention', variant: 'warning', help: issues.join(' ') }
        : { label: 'Connected', variant: 'success', help: null };
    case 'reconnect':
      return { label: 'Connection ended', variant: 'danger', help: `Your ${MADISON_PLATFORM_LABELS[platform]} connection has ended.` };
    case 'not_found':
      return { label: 'Choose again', variant: 'warning', help: 'Madison no longer reaches this ad account in Zernio.' };
    case 'not_chosen':
      return { label: 'Not monitored', variant: 'warning', help: null };
    case 'missing':
      return { label: 'Not connected', variant: 'neutral', help: null };
    case 'no_access':
      return { label: 'Not visible', variant: 'neutral', help: 'Give Madison access to accounts in Zernio to see its health.' };
    case 'unknown':
      return { label: 'Not known', variant: 'neutral', help: null };
  }
}

/** The platform has no login that works: its main button opens one. */
export const needsLogin = (state: AdsConnection['state']): boolean => state === 'missing' || state === 'reconnect';

/** The Codex sign-in of a Codex install, for its row. `line`: what to do when it does not work; the badge says the rest. */
export function codexText(model: Extract<NonNullable<SetupStatus['model']>, { runtime: 'codex' }>): StateText & { line: string | null } {
  // The one that answers: OpenAI, or the custom endpoint that Codex goes to.
  const who = model.endpoint ? 'The endpoint' : 'OpenAI';
  if (model.refused === 'key')
    return {
      label: 'Key refused',
      variant: 'danger',
      help: null,
      line:
        model.how === 'settings_key'
          ? `${who} refused OPENAI_API_KEY in .env: replace it with a key that works.`
          : `${who} refused the API key: replace it in the panel above with a key that works.`,
    };
  if (model.endpointKeyMissing)
    return {
      label: 'Key needed',
      variant: 'warning',
      help: null,
      line: 'Codex goes to a custom endpoint that has no key. Give it a key where its address is: in the panel above, or as OPENAI_API_KEY next to OPENAI_BASE_URL in .env.',
    };
  if (model.refused === 'login_key')
    return {
      label: 'Key refused',
      variant: 'danger',
      help: null,
      line: 'OpenAI refused the API key that Codex logged in with (codex login). Type a key in the panel above, or log Codex in again.',
    };
  if (model.refused === 'login')
    return { label: 'Login needed', variant: 'warning', help: null, line: 'Your ChatGPT login has expired. Log in again.' };
  if (model.how !== null) return { label: 'Logged in', variant: 'success', help: null, line: null };
  return { label: 'Not known', variant: 'neutral', help: null, line: null };
}

export function claudeText({ claude, agentDown, model }: Pick<SetupStatus, 'claude' | 'agentDown' | 'model'>): StateText {
  if (agentDown) return { label: 'No answer', variant: 'danger', help: 'The agent service does not answer. Check that it runs.' };
  // On a Codex or a Gemini install nothing new runs on Claude: no Claude login is asked for.
  if (model && model.runtime !== 'claude' && claude?.state !== 'ok') return { label: 'Not used', variant: 'neutral', help: null };
  if (claude?.state === 'needed') return { label: 'Login needed', variant: 'warning', help: null };
  if (claude?.state === 'ok') return { label: 'Logged in', variant: 'success', help: null };
  return { label: 'Not known', variant: 'neutral', help: null };
}
