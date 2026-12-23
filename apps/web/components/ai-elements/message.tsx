'use client';

// From AI Elements (Apache-2.0), changed by Zernio. See THIRD_PARTY_NOTICES.md.
import { cn } from '@/libs/utils/cn';
import { code } from '@streamdown/code';
import type { UIMessage } from 'ai';
import type { ComponentProps, HTMLAttributes } from 'react';
import { memo } from 'react';
import { Streamdown } from 'streamdown';
import { AdCopyBlock } from '@/components/ads/copy/AdCopyBlock';
import { AD_COPY_LANGUAGE } from '@/components/ads/copy/ad-copy-block';

export type MessageProps = HTMLAttributes<HTMLDivElement> & {
  from: UIMessage['role'];
};

export const Message = ({ className, from, ...props }: MessageProps) => (
  <div
    className={cn(
      'group flex w-full max-w-[95%] flex-col gap-2',
      from === 'user' ? 'is-user ml-auto justify-end' : 'is-assistant',
      className,
    )}
    {...props}
  />
);

export type MessageContentProps = HTMLAttributes<HTMLDivElement>;

export const MessageContent = ({ children, className, ...props }: MessageContentProps) => (
  <div
    className={cn(
      'is-user:dark flex w-fit min-w-0 max-w-full flex-col gap-2 overflow-hidden text-sm',
      'group-[.is-user]:ml-auto group-[.is-user]:rounded-lg group-[.is-user]:bg-secondary group-[.is-user]:px-4 group-[.is-user]:py-3 group-[.is-user]:text-foreground',
      'group-[.is-assistant]:text-foreground',
      className,
    )}
    {...props}
  >
    {children}
  </div>
);

export type MessageResponseProps = ComponentProps<typeof Streamdown>;

// Madison's text can carry content outsiders wrote (search terms, ad copy); an image would be fetched on render and could leak data in its URL.
// A table shows every row: Streamdown otherwise caps it at 300px and scrolls it inside the message.
// Ad copy comes as a ```ad-copy block and shows as the copy view (components/ads/copy/AdCopyBlock.tsx).
export const streamdownDefaults = {
  plugins: { code, renderers: [{ language: AD_COPY_LANGUAGE, component: AdCopyBlock }] },
  disallowedElements: ['img'],
  tableMaxHeight: 0,
} satisfies Partial<MessageResponseProps>;

// Markers hang outside the list so wrapped lines align with the text; the padding, not a negative margin, keeps them inside MessageContent's overflow-hidden.
const LISTS = '[&_ul]:list-outside [&_ul]:pl-5 [&_ol]:list-outside [&_ol]:pl-6 [&_.contains-task-list]:pl-0';

// Streamdown frames a table twice (a tinted panel around a bordered table); the table's own border is the one kept.
const TABLES =
  '[&_[data-streamdown=table-wrapper]]:rounded-none [&_[data-streamdown=table-wrapper]]:border-0 [&_[data-streamdown=table-wrapper]]:bg-transparent [&_[data-streamdown=table-wrapper]]:p-0';

// On a phone a table must fit the width, or its last columns are cut at the edge: less padding, smaller text and wrapped cells (a header
// does not stay on one line). A long word still scrolls inside the table's own box. From `sm` up nothing changes.
const TABLES_PHONE =
  'max-sm:[&_[data-streamdown=table-header-cell]]:whitespace-normal max-sm:[&_[data-streamdown=table-header-cell]]:px-2 max-sm:[&_[data-streamdown=table-header-cell]]:py-1.5 max-sm:[&_[data-streamdown=table-header-cell]]:text-xs max-sm:[&_[data-streamdown=table-header-cell]]:break-words ' +
  'max-sm:[&_[data-streamdown=table-cell]]:px-2 max-sm:[&_[data-streamdown=table-cell]]:py-1.5 max-sm:[&_[data-streamdown=table-cell]]:text-xs max-sm:[&_[data-streamdown=table-cell]]:break-words';

// A task list item gets its checkbox where the bullet would be, with wrapped lines hanging under the text.
const TASK_ITEMS =
  '[&_.task-list-item]:relative [&_.task-list-item]:list-none [&_.task-list-item]:pl-6 [&_.task-list-item_input]:absolute [&_.task-list-item_input]:left-0 [&_.task-list-item_input]:top-[0.45rem] [&_.task-list-item_input]:m-0';

export const MessageResponse = memo(
  ({ className, ...props }: MessageResponseProps) => (
    <Streamdown
      className={cn('size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0', LISTS, TASK_ITEMS, TABLES, TABLES_PHONE, className)}
      {...streamdownDefaults}
      {...props}
    />
  ),
  (prevProps, nextProps) => prevProps.children === nextProps.children && nextProps.isAnimating === prevProps.isAnimating,
);

MessageResponse.displayName = 'MessageResponse';
