import { colors, shadows, typography } from './tokens.ts';
import { MOTION_PHASES, productTheme, scaleTokens, legacyRoles } from './product-tokens.ts';
import { websiteTheme } from './website-tokens.ts';

type SemanticColor = keyof typeof legacyRoles;
type ColorValue = string | Record<string, string>;

const COLORS_LEFT_TO_TAILWIND_DEFAULTS = new Set<string>(['white']);
const NESTED_VARIANTS = ['foreground', 'subtle', 'border'];
const GROUP_PREFIXES: Record<string, string> = { sidebar: 'background' };
const TEXT_SIZE_PREFIX = 'text-';

const cssVariableColor = (token: string) => `hsl(var(--${token}))`;

function placeSemanticToken(token: SemanticColor): { group: string; key: string } | null {
  for (const [prefix, defaultVariant] of Object.entries(GROUP_PREFIXES)) {
    if (!token.startsWith(`${prefix}-`)) continue;
    const variant = token.slice(prefix.length + 1);
    return { group: prefix, key: variant === defaultVariant ? 'DEFAULT' : variant };
  }
  const variant = NESTED_VARIANTS.find((suffix) => token.endsWith(`-${suffix}`) && token.slice(0, -suffix.length - 1) in legacyRoles);
  return variant ? { group: token.slice(0, -variant.length - 1), key: variant } : null;
}

function buildSemanticColors(): Record<string, ColorValue> {
  const tokens = Object.keys(legacyRoles) as SemanticColor[];
  const placements = new Map(tokens.map((token) => [token, placeSemanticToken(token)]));
  const groupBases = new Set([...placements.values()].flatMap((placement) => (placement ? [placement.group] : [])));
  const result: Record<string, ColorValue> = {};
  for (const token of tokens) {
    const placement = placements.get(token) ?? (groupBases.has(token) ? { group: token, key: 'DEFAULT' } : null);
    if (!placement) {
      result[token] = cssVariableColor(token);
      continue;
    }
    const group = (result[placement.group] ??= {}) as Record<string, string>;
    group[placement.key] = cssVariableColor(token);
  }
  return result;
}

const brandColors = Object.fromEntries(
  Object.entries(colors)
    .filter(([name]) => !COLORS_LEFT_TO_TAILWIND_DEFAULTS.has(name))
    .map(([name, value]) => [name, typeof value === 'string' ? value : { ...value }]),
) as Record<string, ColorValue>;

const BRAND_THEME_PREFIX = 'brand/';

// `brand/default` is `bg-brand`, the rest keep their name: `bg-brand-hover`, `bg-brand-subtle`, `text-brand-text`.
const productBrandColors = Object.fromEntries(
  Object.keys(productTheme)
    .filter((token) => token.startsWith(BRAND_THEME_PREFIX))
    .map((token) => {
      const variant = token.slice(BRAND_THEME_PREFIX.length);
      return [variant === 'default' ? 'DEFAULT' : variant, `hsl(var(--${token.replace('/', '-')}))`];
    }),
);

// The website's Theme by its Figma name: `bg/page` is `bg-bg-page`, `text/secondary` `text-text-secondary`, `border/default`
// `border-border-default`. `brand/*` already has its classes above and `shadow/color` is no colour class.
const WEBSITE_GROUPS_WITH_OWN_CLASSES = new Set(['brand', 'shadow']);

function buildWebsiteThemeColors(): Record<string, Record<string, string>> {
  const groups: Record<string, Record<string, string>> = {};
  for (const token of Object.keys(websiteTheme)) {
    const [group, name] = token.split('/');
    if (WEBSITE_GROUPS_WITH_OWN_CLASSES.has(group)) continue;
    (groups[group] ??= {})[name] = cssVariableColor(token.replace('/', '-'));
  }
  return groups;
}

function withWebsiteTheme(semantic: Record<string, ColorValue>): Record<string, ColorValue> {
  const merged = { ...semantic };
  for (const [group, shades] of Object.entries(buildWebsiteThemeColors())) {
    const existing = merged[group];
    merged[group] = typeof existing === 'string' ? { DEFAULT: existing, ...shades } : { ...existing, ...shades };
  }
  return merged;
}

const tokenTextSizes = Object.fromEntries(
  Object.keys(scaleTokens)
    .filter((name) => name.startsWith(TEXT_SIZE_PREFIX))
    .map((name) => [name.slice(TEXT_SIZE_PREFIX.length), `var(--${name})`]),
);

const motionPhaseValues = (property: 'duration' | 'ease') =>
  Object.fromEntries(MOTION_PHASES.map((phase) => [phase, `var(--motion-${phase}-${property})`]));

export const tailwindThemeExtension = {
  colors: { ...brandColors, ...withWebsiteTheme(buildSemanticColors()), brand: productBrandColors },
  fontFamily: {
    sans: [...typography.fontFamily.sans],
    // /dashboard swaps mono for Geist Mono through this variable (emitted by tokens:build under data-look="v2"); other pages keep the stack.
    mono: ['var(--font-look-mono, Menlo)', ...typography.fontFamily.mono],
    pixel: ['var(--font-geist-pixel-square, Menlo)', ...typography.fontFamily.mono],
  },
  boxShadow: { glow: shadows.glow },
  fontSize: tokenTextSizes,
  transitionDuration: motionPhaseValues('duration'),
  transitionTimingFunction: motionPhaseValues('ease'),
};
