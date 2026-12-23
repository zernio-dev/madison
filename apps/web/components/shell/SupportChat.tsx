'use client';

import { createContext, type ReactNode, useContext, useEffect, useMemo } from 'react';

import { toast } from '@/components/ui/sonner';
import { ZERNIO_SUPPORT } from '@/libs/site-links';
import { type ChatPerson, dropChatOfOthers, openCrisp } from '@/libs/support-chat/crisp';

export type OpenSupportChat = (details?: { errorId?: string }) => void;

const SupportChatContext = createContext<OpenSupportChat | null>(null);

const TOAST_ID = 'support-chat';

/**
 * Gives the app's pages the support chat (`useSupportChat`). `websiteId` is null when there is none (`supportChatId`), and the
 * hook then gives null too. An ad blocker that stops the chat ends in a notice with a link to Zernio's support page.
 */
export function SupportChatProvider({
  websiteId,
  person: { userId, name, email, role },
  children,
}: {
  websiteId: string | null;
  person: ChatPerson;
  children: ReactNode;
}) {
  useEffect(() => {
    if (websiteId) dropChatOfOthers(userId);
  }, [websiteId, userId]);
  const open = useMemo<OpenSupportChat | null>(() => {
    if (!websiteId) return null;
    return (details) => {
      toast.loading('Opening the support chat…', { id: TOAST_ID, duration: Infinity });
      const dismiss = () => void toast.dismiss(TOAST_ID);
      void openCrisp(websiteId, { userId, name, email, role }, details, dismiss).then((opened) => {
        if (opened) return dismiss();
        toast.error('The chat did not open. Reload the page, or check your ad blocker.', {
          id: TOAST_ID,
          duration: 15_000,
          action: { label: 'Support page', onClick: () => window.open(ZERNIO_SUPPORT, '_blank', 'noopener') },
        });
      });
    };
  }, [websiteId, userId, name, email, role]);
  return <SupportChatContext.Provider value={open}>{children}</SupportChatContext.Provider>;
}

/**
 * Opens the support chat, with the error id when the person asks about an error. Null where there is no chat (a self-hosted
 * install, no Crisp id, a page outside the app): show a link to `ZERNIO_SUPPORT` there, or nothing.
 */
export function useSupportChat(): OpenSupportChat | null {
  return useContext(SupportChatContext);
}
