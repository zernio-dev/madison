"use client";

import type { ComponentType, ReactNode } from 'react';
import { Pause } from '@/components/ui/icons';
import { capitalize } from '@/libs/utils/capitalize';
import { cn } from '@/libs/utils/cn';

export type PillVariant = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

// Map known statuses to variants
const STATUS_VARIANTS: Record<string, PillVariant> = {
  // Broadcasts
  draft: 'neutral',
  scheduled: 'info',
  pending_approval: 'warning',
  sending: 'warning',
  completed: 'success',
  cancelled: 'neutral',
  failed: 'danger',

  // Sequences
  active: 'success',
  paused: 'neutral',

  // Contacts
  subscribed: 'success',
  unsubscribed: 'neutral',
  blocked: 'danger',
  'opted out': 'neutral',

  // Enrollments
  exited: 'danger',

  // Delivery
  pending: 'info',
  // Comment automations: waiting on the follow-gate confirm tap
  gated: 'warning',
  sent: 'info',
  delivered: 'success',
  read: 'success',

  // Connections
  connected: 'success',
  restricted: 'warning',

  // Webhooks
  success: 'success',
  failing: 'danger',

  // Generic
  published: 'success',
  partial: 'warning',
  queued: 'info',
  processing: 'warning',
  publishing: 'info',
  uploading: 'info',
  approved: 'success',
  rejected: 'danger',
  inactive: 'danger',

  // Not states: grey, so the row's colour stays on its real status
  owner: 'neutral',
  default: 'neutral',
  hidden: 'neutral',
};

// A state that grey alone does not tell apart from "off" leads with its icon.
const STATUS_ICONS: Record<string, ComponentType<{ 'aria-hidden'?: boolean; className?: string }>> = {
  paused: Pause,
};

const VARIANT_CLASSES: Record<PillVariant, string> = {
  success: 'bg-success-subtle text-success',
  warning: 'bg-warning-subtle text-warning',
  danger: 'bg-danger-subtle text-danger',
  info: 'bg-info-subtle text-info',
  neutral: 'bg-neutral-fill text-muted-foreground',
};

interface StatusPillProps {
  /** Known status string (auto-mapped to variant) */
  status?: string;
  /** Custom label (overrides status as display text) */
  label?: string;
  /** Force a specific variant (overrides auto-mapping) */
  variant?: PillVariant;
  /** Tooltip; defaults to the label, which may be truncated. */
  title?: string;
  /** An icon after the label, inside the pill and in its colour, e.g. the info mark of a state that explains itself. */
  suffix?: ReactNode;
  /** `sm` is the 20px box the logs table keeps until that page is redesigned. */
  size?: 'md' | 'sm';
  className?: string;
}

export function StatusPill({ status, label, variant, title, suffix, size = 'md', className }: StatusPillProps) {
  const displayText = label || status || '';
  // A custom label keeps its status's colour: the lookup tries the status before the text shown.
  const resolvedVariant = variant || STATUS_VARIANTS[(status ?? '').toLowerCase()] || STATUS_VARIANTS[displayText.toLowerCase()] || 'neutral';
  const Icon = STATUS_ICONS[(status ?? '').toLowerCase()] ?? STATUS_ICONS[displayText.toLowerCase()];

  return (
    <span
      data-slot="status-pill"
      title={title ?? displayText}
      className={cn(
        "inline-flex items-center px-1.5 py-0 rounded-sm text-2xs font-medium leading-5 truncate max-w-40 look-v2:max-w-56 look-v2:inline-block look-v2:h-6 look-v2:px-2 look-v2:py-0 look-v2:text-sm look-v2:font-normal look-v2:leading-6",
        VARIANT_CLASSES[resolvedVariant],
        // Stays inline-block with the icon set inline, since the new look capitalises the label with ::first-letter, which a flex box ignores.
        suffix && "look-v2:pr-1.5 [&>svg:last-child]:ml-0.5 [&>svg:last-child]:inline [&>svg:last-child]:size-3.5 look-v2:[&>svg:last-child]:size-4 look-v2:[&>svg:last-child]:ml-1.5 [&>svg:last-child]:align-[-2px] look-v2:[&>svg:last-child]:align-[-3px]",
        size === 'sm' && "look-v2:h-5 look-v2:px-1 look-v2:leading-5",
        Icon && "look-v2:pl-1.5",
        className
      )}
    >
      {/* With an icon first, ::first-letter no longer reaches the label, so it is capitalised here. */}
      {Icon && <Icon aria-hidden className="mr-0.5 inline size-3.5 align-[-2px] look-v2:mr-1.5 look-v2:size-4 look-v2:align-[-3px]" />}
      {Icon ? capitalize(displayText) : displayText}
      {suffix}
    </span>
  );
}
