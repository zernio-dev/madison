import type { Problem } from '@madison/core/madison';
import type { Tone } from './tone';

export const SEVERITY_TAG: Record<Problem['severity'], { label: string; tone: Tone }> = {
  critical: { label: 'Critical', tone: 'danger' },
  warn: { label: 'Warning', tone: 'warning' },
  info: { label: 'Info', tone: 'info' },
};
