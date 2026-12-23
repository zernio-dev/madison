'use client';

import 'streamdown/styles.css';
import { MessageResponse } from '@/components/ai-elements/message';

/** Madison writes markdown everywhere; this is the chat's renderer, so a feed item reads like a chat answer. */
export function Markdown({ children, className }: { children: string; className?: string }) {
  return <MessageResponse className={className}>{children}</MessageResponse>;
}
