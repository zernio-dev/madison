'use client';

import type { SetupAnswer } from '@madison/core/madison';
import { CLOUD_KEY_LABELS, CLOUD_PROVIDER_KEYS } from '@madison/core/madison/setup/cloud-keys-contract';
import { loginNeeded } from '@madison/core/madison/setup/contract';
import type { RuleDraft } from '@madison/core/madison/user-rules/contract';
import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { keyHref } from '../settings/cloud-keys-api';

/** What Madison misses to write a rule from words, and the page that takes it: null for a person who cannot add it. */
export type ModelNeed = { text: string; action: { label: string; href: string } | null };

const LOG_IN = {
  claude: { text: 'Log in to Claude to describe a rule.', label: 'Log in to Claude' },
  codex: { text: 'Log in to OpenAI to describe a rule.', label: 'Log in to OpenAI' },
  gemini: { text: 'Add a Gemini key to describe a rule.', label: 'Add a Gemini key' },
} as const;

/**
 * Null when the model has its login, or when that is not known: the server says then what is wrong. `owner`: the person may add a key
 * (a member of a cloud workspace may not).
 */
export function modelNeedOf({ setup, owner }: { setup: SetupAnswer | undefined; owner: boolean }): ModelNeed | null {
  if (!setup || !loginNeeded(setup)) return null;
  const runtime = setup.model?.runtime ?? 'claude';
  if (!setup.cloud) {
    const { text, label } = LOG_IN[runtime];
    return { text, action: { label, href: '/settings' } };
  }
  const key = CLOUD_PROVIDER_KEYS[runtime];
  const name = CLOUD_KEY_LABELS[key];
  return owner
    ? { text: `Madison needs your ${name} to write a rule.`, action: { label: 'Add the key', href: keyHref(key) } }
    : { text: `Madison needs the ${name} of an owner of the workspace to write a rule.`, action: null };
}

/** The main button while the model has no login: to the page that takes it. `mayLeave` asks first when the form holds something that the person typed. */
export function OpenLogin({ action, mayLeave }: { action: NonNullable<ModelNeed['action']>; mayLeave: () => Promise<boolean> }) {
  const router = useRouter();
  const leave = async () => {
    if (await mayLeave()) router.push(action.href);
  };
  return (
    <Button type="button" onClick={() => void leave()}>
      {action.label}
    </Button>
  );
}

/** The main button of the words. `arrived`: a rule for the form, given on once to `onArrive`. */
export function WriteRule({
  ready,
  writing,
  arrived,
  onWrite,
  onArrive,
}: {
  ready: boolean;
  writing: boolean;
  arrived: RuleDraft | null;
  onWrite: () => void;
  onArrive: () => void;
}) {
  const given = useRef<RuleDraft | null>(null);
  useEffect(() => {
    if (!arrived || given.current === arrived) return;
    given.current = arrived;
    onArrive();
  }, [arrived, onArrive]);
  return (
    <Button type="button" disabled={!ready} loading={writing} onClick={onWrite}>
      {writing ? 'Writing the rule…' : 'Write the rule'}
    </Button>
  );
}
