/**
 * Re-export of the shared dashboard chart tokens. The constants moved to
 * libs/dashboards/chart-style.ts when the posts dashboard adopted recharts;
 * this file keeps the existing per-component imports working without
 * touching every dashboard chart file.
 */

export { AXIS_STYLE, CHART_COLORS, GRID_STYLE, PALETTE, SEVERITY_COLORS, TOOLTIP_STYLE } from '@/libs/dashboards/chart-style';
