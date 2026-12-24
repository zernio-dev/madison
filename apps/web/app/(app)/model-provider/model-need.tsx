'use client';

import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

import type { CloudProvider } from '@madison/core/madison/setup/cloud-keys-contract';
import { modelNeededOf } from '@madison/core/madison/setup/model-needed';

import { ModelPanel } from './ModelPanel';

interface Need {
  /** The one key that helps: of a chat that keeps its provider. Null: any model. */
  provider: CloudProvider | null;
  onReady: () => void;
  onClose?: () => void;
}

/** Opens the panel for `need`, and answers with what drops it again: a need that still waits then ends as with a closed panel. */
type OpenModel = (need: Need) => () => void;

const ModelNeedContext = createContext<OpenModel | null>(null);

/**
 * The one panel of the model for every page under it: work that Madison refuses for want of a model asks for it here (`useModelNeed`).
 * Two parts of a page can wait for the same model: it is asked for once, and both go on.
 */
export function ModelNeedProvider({ children }: { children: ReactNode }) {
  const [needs, setNeeds] = useState<readonly Need[]>([]);
  const waiting = useRef<readonly Need[]>([]);
  const show = useCallback((next: readonly Need[]) => {
    waiting.current = next;
    setNeeds(next);
  }, []);
  const open = useCallback<OpenModel>(
    (need) => {
      show([...waiting.current, need]);
      return () => {
        if (!waiting.current.includes(need)) return;
        show(waiting.current.filter((other) => other !== need));
        need.onClose?.();
      };
    },
    [show],
  );
  const end = (tell: (need: Need) => void) => {
    const ended = waiting.current;
    show([]);
    for (const need of ended) tell(need);
  };
  const close = () => end((need) => need.onClose?.());
  return (
    <ModelNeedContext.Provider value={open}>
      {children}
      <ModelPanel
        open={needs.length > 0}
        only={needs[0]?.provider ?? null}
        onClose={close}
        // Over a form that waits for its work, the X goes back to the form, as Back does: the form cannot close before that.
        confirmClose={() => {
          close();
          return false;
        }}
        onReady={() => end((need) => need.onReady())}
      />
    </ModelNeedContext.Provider>
  );
}

/** No model came, as the panel was closed or its page was left: nothing was started. The words are the ones of the refusal. */
export class NoModelGiven extends Error {}

/**
 * For work that needs a model. `needModel` opens the panel when `error` is a refusal for want of a model, and says whether it did.
 * `withModel` runs `work`, and once more when a model came. The panel goes away with the part of the page that asked, and with `dropNeed`:
 * a model that comes later then starts nothing.
 */
export function useModelNeed() {
  const open = useContext(ModelNeedContext);
  const drops = useRef<(() => void)[]>([]);
  const dropNeed = useCallback(() => {
    for (const drop of drops.current.splice(0)) drop();
  }, []);
  // The part of the page that asked can be gone when the refusal comes: then nothing opens over the page that the person went to.
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      dropNeed();
    };
  }, [dropNeed]);
  return useMemo(() => {
    const needModel = (error: unknown, then: Omit<Need, 'provider'>): boolean => {
      const needed = modelNeededOf((error as { details?: unknown } | null)?.details);
      if (!needed || !open || !here.current) return false;
      drops.current.push(open({ ...then, provider: needed.provider }));
      return true;
    };
    const withModel = async <T,>(work: () => Promise<T>): Promise<T> => {
      try {
        return await work();
      } catch (error) {
        return new Promise<T>((resolve, reject) => {
          const asked = needModel(error, {
            onReady: () => void work().then(resolve, reject),
            onClose: () => reject(new NoModelGiven((error as Error).message)),
          });
          if (!asked) reject(error as Error);
        });
      }
    };
    return { needModel, withModel, dropNeed };
  }, [open, dropNeed]);
}
