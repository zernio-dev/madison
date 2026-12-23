
/** Madison's palette (`app/madison-charts.css`), one hue per name. */
export const PALETTE = {
  green: 'hsl(var(--chart-green))',
  blue: 'hsl(var(--chart-blue))',
  amber: 'hsl(var(--chart-amber))',
  orange: 'hsl(var(--chart-orange))',
  red: 'hsl(var(--chart-red))',
  pink: 'hsl(var(--chart-pink))',
  purple: 'hsl(var(--chart-purple))',
  teal: 'hsl(var(--chart-teal))',
  gray: 'hsl(var(--chart-gray))',
} as const;

/** How serious a problem is: the same three colours in every chart, legend and dot. */
export const SEVERITY_COLORS = { critical: PALETTE.red, warn: PALETTE.amber, info: PALETTE.blue } as const;

export const CHART_COLORS = {
  primary: PALETTE.blue,
  primaryFade: `color-mix(in srgb, ${PALETTE.blue} 45%, transparent)`,
  primaryDeep: PALETTE.purple,
  loss: PALETTE.amber,
  lossFade: `color-mix(in srgb, ${PALETTE.amber} 45%, transparent)`,
  churnLine: PALETTE.pink,
  churnLineFade: `color-mix(in srgb, ${PALETTE.pink} 45%, transparent)`,
  success: PALETTE.green,
  successFade: `color-mix(in srgb, ${PALETTE.green} 45%, transparent)`,
  failure: PALETTE.red,
  failureFade: `color-mix(in srgb, ${PALETTE.red} 45%, transparent)`,
  neutral: PALETTE.gray,
  info: PALETTE.teal,
} as const;

/**
 * Per-ad-platform series colors + labels, keyed by the POSTING-platform
 * names that the daily ad metric rows carry (Meta ads are stored as
 * 'facebook', X ads as 'twitter'). Single source, so every chart colors a
 * platform identically.
 */
export const AD_PLATFORM_COLORS: Record<string, string> = {
  facebook: PALETTE.blue,
  meta: PALETTE.blue,
  google: PALETTE.green,
  linkedin: PALETTE.teal,
  tiktok: PALETTE.pink,
  pinterest: PALETTE.red,
  twitter: PALETTE.gray,
  x: PALETTE.gray,
};
export const AD_PLATFORM_LABELS: Record<string, string> = {
  facebook: 'Meta',
  meta: 'Meta',
  google: 'Google',
  linkedin: 'LinkedIn',
  tiktok: 'TikTok',
  pinterest: 'Pinterest',
  twitter: 'X',
  x: 'X',
};

/** Recharts tooltip styling that matches the dashboards' card chrome. */
export const TOOLTIP_STYLE = {
  backgroundColor: 'hsl(var(--card))',
  border: '1px solid hsl(var(--border))',
  borderRadius: 6,
  fontSize: 12,
  padding: '8px 12px',
} as const;

/** Standard X/Y axis styling: muted foreground tick text, no chart border. */
export const AXIS_STYLE = {
  stroke: 'hsl(var(--muted-foreground))',
  fontSize: 11,
  tickLine: false,
  axisLine: false,
} as const;

/**
 * Series colours, read through the `--series-*` variables `.chart-series` sets from the `chart/*` tokens under the new
 * look (MetricsView's chart panels carry the class); elsewhere each falls back to the colour today's look drew there.
 * Ordinary data takes `panel`; what is not the focus (earlier days, logs volume) takes `neutral` and a previous period
 * `comparison`. `success` and `danger` are only for a good or a failed outcome.
 */
export const SERIES = {
  // The Madison charts still name these by their old palette position; they read `.chart-series` nowhere.
  blue: `var(--series-3, ${CHART_COLORS.primary})`,
  coral: `var(--series-1, ${CHART_COLORS.success})`,
  green: `var(--series-4, ${CHART_COLORS.loss})`,
  amber: `var(--series-5, ${CHART_COLORS.neutral})`,
  ink: `var(--series-2, ${CHART_COLORS.info})`,
  panel: `var(--series-panel, ${CHART_COLORS.primary})`,
  neutral: `var(--series-neutral, ${CHART_COLORS.neutral})`,
  comparison: `var(--series-comparison, ${CHART_COLORS.neutral})`,
  line: `var(--series-line, ${CHART_COLORS.primaryDeep})`,
  /** A good outcome only (read, delivered, a met target). */
  success: `var(--series-success, ${CHART_COLORS.success})`,
  /** Failure only (failed, errors, a missed target). */
  danger: `var(--series-danger, ${CHART_COLORS.failure})`,
} as const;

/** The lighter shade of a series, for a second series of the same family in one panel (sent beside received). */
export const lighter = (color: string) => `color-mix(in srgb, ${color} 40%, hsl(var(--card)))`;

/** The same colours in palette order, for series that are categories rather than metrics (one line per network). */
// Each fallback is what today's look drew in that slot.
export const SERIES_COLORS = [
  `var(--series-1, ${CHART_COLORS.primary})`,
  `var(--series-2, ${CHART_COLORS.success})`,
  `var(--series-3, ${CHART_COLORS.loss})`,
  `var(--series-4, ${CHART_COLORS.neutral})`,
  `var(--series-5, ${CHART_COLORS.info})`,
] as const;

/**
 * A chart inside a panel: with the panel's 8px padding these margins put the axis labels 12px from its edges, and the
 * Y axis sizes to its longest label instead of reserving a fixed width.
 */
export const PANEL_CHART_MARGIN = { top: 12, right: 4, bottom: 4, left: 4 } as const;
export const PANEL_X_AXIS = { ...AXIS_STYLE, height: 22, tickMargin: 5, minTickGap: 24 } as const;
export const PANEL_Y_AXIS = { ...AXIS_STYLE, width: 'auto', tickMargin: 2 } as const;

/**
 * Horizontal gridlines only. Vertical lines compete visually with X-axis
 * ticks; the lower opacity keeps them from competing with the data series.
 */
export const GRID_STYLE = {
  stroke: 'hsl(var(--muted-foreground))',
  strokeOpacity: 0.25,
  vertical: false,
} as const;

/**
 * One colour per network for multi-series charts: its brand hue at the tone of the chart palette (`chart/platform/*`)
 * inside `.chart-series`, its brand colour elsewhere. A consumer that asks for an unknown platform falls back to
 * `PLATFORM_COLOR_FALLBACK`.
 */
export const PLATFORM_COLORS: Record<string, string> = {
  instagram: `var(--series-platform-instagram, #E1306C)`,
  facebook: `var(--series-platform-facebook, #1877F2)`,
  twitter: `var(--series-platform-twitter, #1f2937)`,
  linkedin: `var(--series-platform-linkedin, #0A66C2)`,
  tiktok: `var(--series-platform-tiktok, #0ea5e9)`,
  youtube: `var(--series-platform-youtube, #FF0000)`,
  threads: `var(--series-platform-threads, #a78bfa)`,
  pinterest: `var(--series-platform-pinterest, #E60023)`,
  reddit: `var(--series-platform-reddit, #FF4500)`,
  bluesky: `var(--series-platform-bluesky, #0085ff)`,
  telegram: `var(--series-platform-telegram, #0088CC)`,
  googlebusiness: `var(--series-platform-googlebusiness, #34A853)`,
  whatsapp: `var(--series-platform-whatsapp, #25D366)`,
  discord: `var(--series-platform-discord, #5865F2)`,
  snapchat: `var(--series-platform-snapchat, #FFFC00)`,
};
export const PLATFORM_COLOR_FALLBACK = '#64748b'; // slate-500

const AD_NETWORK: Record<string, string> = {
  metaads: 'facebook',
  linkedinads: 'linkedin',
  pinterestads: 'pinterest',
  tiktokads: 'tiktok',
  xads: 'twitter',
  redditads: 'reddit',
};

/**
 * The series colour of a platform or ad network key in a dashboard chart: an ad network takes its social network's
 * colour, and one with no network of its own (Google, Microsoft, OpenAI ads) the palette's stone.
 */
export function platformChartColor(platform: string): string {
  return PLATFORM_COLORS[platform] ?? PLATFORM_COLORS[AD_NETWORK[platform]] ?? SERIES_COLORS[3];
}
