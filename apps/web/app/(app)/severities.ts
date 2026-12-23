import type { LiveCount } from '@madison/core/madison';
import { SEVERITY_COLORS } from '@/components/admin-ui/chart-style';

export const SEVERITIES = [
  { key: 'critical', label: 'Critical', color: SEVERITY_COLORS.critical },
  { key: 'warn', label: 'Warning', color: SEVERITY_COLORS.warn },
  { key: 'info', label: 'Info', color: SEVERITY_COLORS.info },
] as const;

export type Severity = (typeof SEVERITIES)[number]['key'];

export const sumCounts = (rows: LiveCount[]) => rows.reduce((total, row) => total + row.count, 0);
