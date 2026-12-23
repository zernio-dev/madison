/**
 * The product's design tokens, named one to one with the Figma file `Product`: the `Primitives` (raw colours in scales,
 * no meaning) and `Theme` (what each colour is for, Light and Dark modes) variable collections, the `Scale` collection
 * (sizes, radius and spacing), the `shadow/*` effect styles and the `type/*` text styles. A change made there is the same
 * edit here. `pnpm tokens:build` turns them into `app/product-tokens.css`; never edit the generated CSS.
 *
 * They apply under `data-look="v2"`. Pages without the attribute read the LEGACY block at the end of this file.
 */

import { hexToHslTriplet } from './hex-to-hsl.ts';
import { resolveLegacyPrimitiveRef, type LegacyPrimitiveRef } from './legacy-primitives.ts';
import { colors } from './tokens.ts';
import type { TypeStyle } from './website-tokens.ts';

/** `#RRGGBB`, or `#RRGGBB/N` for that colour at N% opacity. */
export const productPrimitives = {
  'neutral/0': '#FFFFFF',
  'neutral/50': '#FAFAFA',
  'neutral/100': '#F2F2F2',
  'neutral/200': '#E4E4E4',
  'neutral/300': '#D4D4D4',
  'neutral/400': '#A3A3A3',
  'neutral/500': '#6B6B6B',
  'neutral/600': '#525252',
  'neutral/700': '#333333',
  'neutral/750': '#212122',
  'neutral/800': '#1A1A1A',
  'neutral/850': '#1C1C1D',
  'neutral/900': '#151516',
  'neutral/950': '#0F0F10',

  'neutral-800-alpha/45': '#1A1A1A/45',
  'neutral-500-alpha/45': '#6B6B6B/45',
  'neutral-50-alpha/60': '#FAFAFA/60',
  'neutral-500-alpha/60': '#6B6B6B/60',

  'cream/50': '#FAF9F8',
  'cream/100': '#F6F4F0',

  'cream-alpha/50': '#5C4425/3',
  'cream-alpha/100': '#5C4425/5',

  'alpha/50': '#000000/4',
  'alpha/100': '#000000/6',
  'alpha/200': '#000000/10',
  'alpha/300': '#000000/18',
  'alpha/400': '#000000/30',
  'alpha/500': '#000000/50',
  'alpha/600': '#000000/60',
  'alpha/700': '#000000/75',

  'white-alpha/50': '#FFFFFF/4',
  'white-alpha/100': '#FFFFFF/6',
  'white-alpha/200': '#FFFFFF/10',
  'white-alpha/300': '#FFFFFF/18',
  'white-alpha/400': '#FFFFFF/30',
  'white-alpha/500': '#FFFFFF/50',
  'white-alpha/600': '#FFFFFF/60',
  'white-alpha/700': '#FFFFFF/75',

  'coral/50': '#FBE8E5',
  'coral/450': '#EC4425',
  'coral/500': '#EB3514',
  'coral/550': colors.coral.solid,
  'coral/600': colors.coral.hover,
  'coral/700': colors.coral.text,
  'coral/950': '#261514',

  'red/50': '#FBE0E0',
  'red/300': '#FCA6A6',
  'red/700': '#B9342E',
  'red/950': '#2B1414',
  'amber/50': '#FFF3C5',
  'amber/300': '#FCD44F',
  'amber/700': '#7C4A18',
  'amber/950': '#2B1F0A',
  'green/50': '#E3F4E9',
  'green/300': '#6EE7B7',
  'green/700': '#15803D',
  'green/750': '#147A3A',
  'green/950': '#0D2418',
  'blue/50': '#E4EEFB',
  'blue/300': '#7ED4FC',
  'blue/700': '#1E4A7C',
  'blue/950': '#0E1C2E',
  'purple/300': '#C4B5FD',
  'purple/700': '#6D3FC0',
  'viz/ink/29': '#2E2B28',
  'viz/ink/90': '#E3DDD5',
  'viz/clay/62': '#A97A60',
  'viz/sand/75': '#C9A87C',
  'viz/stone/63': '#8E877D',
  'viz/stone/88': '#DDD6CC',
  'viz/stone/84': '#D3CBBF',
  'viz/stone/81': '#C9C1B5',
  'viz/stone/47': '#5F5A53',
  'viz/stone/40': '#4B4741',
  'viz/stone/33': '#383530',
  'viz/green/53': '#15803D',
  'viz/green/62': '#399D57',
  'viz/red/53': '#B9342E',
  'viz/red/62': '#D5584E',
  'viz/instagram/64': '#BE6F94',
  'viz/facebook/62': '#5B88C8',
  'viz/linkedin/48': '#2F5E9A',
  'viz/linkedin/58': '#4C7CBA',
  'viz/tiktok/66': '#13A7A6',
  'viz/youtube/58': '#B25E59',
  'viz/threads/62': '#9176BE',
  'viz/pinterest/50': '#97454F',
  'viz/pinterest/60': '#B8626B',
  'viz/reddit/66': '#C87E52',
  'viz/bluesky/72': '#57AFE0',
  'viz/telegram/62': '#1895B6',
  'viz/googlebusiness/54': '#3C8049',
  'viz/googlebusiness/64': '#5A9F66',
  'viz/whatsapp/74': '#75BE85',
  'viz/discord/58': '#6E72BA',
  'viz/snapchat/84': '#DFCB7E',
} satisfies Record<string, string>;

type ProductPrimitive = keyof typeof productPrimitives;

export const productTheme = {
  'bg/base': { light: 'cream/50', dark: 'neutral/950' },
  'bg/raised': { light: 'neutral/0', dark: 'neutral/900' },
  'bg/overlay': { light: 'neutral/0', dark: 'neutral/900' },
  'bg/inverse': { light: 'neutral/800', dark: 'neutral/800' },

  'fill/primary': { light: 'cream/50', dark: 'neutral/950' },
  'fill/hover': { light: 'cream-alpha/50', dark: 'white-alpha/50' },
  'fill/selected': { light: 'cream-alpha/100', dark: 'white-alpha/100' },
  'fill/active': { light: 'cream-alpha/100', dark: 'white-alpha/100' },
  // Grey, not cream: neutral pills and skeletons sit on white `bg/raised` panels, where `fill/primary` vanishes.
  'fill/neutral': { light: 'alpha/100', dark: 'white-alpha/200' },
  // WCAG non-text contrast (3:1) on `bg/raised` and `bg/base` in both modes: the off track is all that shows a switch is there and off.
  'fill/control-off': { light: 'neutral/500', dark: 'neutral/500' },
  // A disabled switch is its on (`text/primary`) or off colour dimmed, 45% in light and 60% in dark: the one opacity per mode that keeps a
  // disabled on apart from an enabled off and from a disabled off, and a disabled off visible on panels.
  'fill/control-on-disabled': { light: 'neutral-800-alpha/45', dark: 'neutral-50-alpha/60' },
  'fill/control-off-disabled': { light: 'neutral-500-alpha/45', dark: 'neutral-500-alpha/60' },

  'text/primary': { light: 'neutral/800', dark: 'neutral/50' },
  'text/secondary': { light: 'neutral/600', dark: 'neutral/300' },
  'text/tertiary': { light: 'neutral/500', dark: 'neutral/400' },
  'text/placeholder': { light: 'neutral/400', dark: 'neutral/500' },
  'text/inverse': { light: 'neutral/0', dark: 'neutral/0' },
  'text/link': { light: 'blue/700', dark: 'blue/300' },
  'text/disabled': { light: 'neutral/300', dark: 'neutral/600' },

  'border/default': { light: 'neutral/200', dark: 'neutral/750' },
  'border/subtle': { light: 'neutral/100', dark: 'neutral/850' },
  'border/focus': { light: 'neutral/800', dark: 'neutral/50' },

  // WCAG AA (4.5:1) at small sizes: `brand/default` under white labels, `brand/text` on every surface and on
  // `brand/subtle`. The logo coral `coral/500` stays for display type, fills without text and `chart/1`.
  'brand/default': { light: 'coral/550', dark: 'coral/550' },
  'brand/hover': { light: 'coral/600', dark: 'coral/600' },
  'brand/subtle': { light: 'coral/50', dark: 'coral/950' },
  'brand/text': { light: 'coral/700', dark: 'coral/450' },

  // One shade darker than `green/700` for WCAG AA on `status/success-bg`, like `brand/text`.
  'status/success-fg': { light: 'green/750', dark: 'green/300' },
  'status/success-bg': { light: 'green/50', dark: 'green/950' },
  'status/warning-fg': { light: 'amber/700', dark: 'amber/300' },
  'status/warning-bg': { light: 'amber/50', dark: 'amber/950' },
  'status/danger-fg': { light: 'red/700', dark: 'red/300' },
  'status/danger-bg': { light: 'red/50', dark: 'red/950' },
  // WCAG AA under white labels in both modes, like `brand/default`: the dark `status/danger-fg` (red/300) is a text
  // colour and read 1.9:1 behind the destructive button's white label.
  'status/danger-solid': { light: 'red/700', dark: 'red/700' },
  'status/info-fg': { light: 'blue/700', dark: 'blue/300' },
  'status/info-bg': { light: 'blue/50', dark: 'blue/950' },

  'overlay/scrim': { light: 'alpha/500', dark: 'alpha/600' },
  'shadow/color': { light: 'alpha/200', dark: 'alpha/500' },

  'code/bg': { light: 'neutral/0', dark: 'neutral/900' },
  'code/header': { light: 'cream/50', dark: 'neutral/950' },
  'code/fg': { light: 'neutral/800', dark: 'neutral/100' },
  'code/keyword': { light: 'coral/600', dark: 'coral/500' },
  'code/string': { light: 'green/700', dark: 'green/300' },
  'code/function': { light: 'purple/700', dark: 'purple/300' },
  'code/property': { light: 'amber/700', dark: 'amber/300' },
  'code/constant': { light: 'blue/700', dark: 'blue/300' },
  'code/comment': { light: 'neutral/500', dark: 'neutral/500' },
  'code/punctuation': { light: 'neutral/500', dark: 'neutral/400' },
  'code/line-number': { light: 'neutral/400', dark: 'neutral/600' },
  'code/output-success': { light: 'green/700', dark: 'green/300' },
  'code/output-error': { light: 'red/700', dark: 'red/300' },

  'chart/1': { light: 'coral/500', dark: 'coral/500' },
  'chart/2': { light: 'viz/ink/29', dark: 'viz/ink/90' },
  'chart/3': { light: 'viz/sand/75', dark: 'viz/sand/75' },
  'chart/4': { light: 'viz/stone/63', dark: 'viz/stone/63' },
  'chart/5': { light: 'viz/clay/62', dark: 'viz/clay/62' },
  'chart/neutral': { light: 'viz/stone/88', dark: 'viz/stone/40' },
  'chart/neutral-hover': { light: 'viz/stone/84', dark: 'viz/stone/47' },
  'chart/comparison': { light: 'viz/stone/81', dark: 'viz/stone/33' },
  'chart/line': { light: 'neutral/800', dark: 'neutral/50' },
  'chart/success': { light: 'viz/green/53', dark: 'viz/green/62' },
  'chart/danger': { light: 'viz/red/53', dark: 'viz/red/62' },
  'chart/platform/instagram': { light: 'viz/instagram/64', dark: 'viz/instagram/64' },
  'chart/platform/facebook': { light: 'viz/facebook/62', dark: 'viz/facebook/62' },
  'chart/platform/x': { light: 'viz/ink/29', dark: 'viz/ink/90' },
  'chart/platform/linkedin': { light: 'viz/linkedin/48', dark: 'viz/linkedin/58' },
  'chart/platform/tiktok': { light: 'viz/tiktok/66', dark: 'viz/tiktok/66' },
  'chart/platform/youtube': { light: 'viz/youtube/58', dark: 'viz/youtube/58' },
  'chart/platform/threads': { light: 'viz/threads/62', dark: 'viz/threads/62' },
  'chart/platform/pinterest': { light: 'viz/pinterest/50', dark: 'viz/pinterest/60' },
  'chart/platform/reddit': { light: 'viz/reddit/66', dark: 'viz/reddit/66' },
  'chart/platform/bluesky': { light: 'viz/bluesky/72', dark: 'viz/bluesky/72' },
  'chart/platform/telegram': { light: 'viz/telegram/62', dark: 'viz/telegram/62' },
  'chart/platform/googlebusiness': { light: 'viz/googlebusiness/54', dark: 'viz/googlebusiness/64' },
  'chart/platform/whatsapp': { light: 'viz/whatsapp/74', dark: 'viz/whatsapp/74' },
  'chart/platform/discord': { light: 'viz/discord/58', dark: 'viz/discord/58' },
  'chart/platform/snapchat': { light: 'viz/snapchat/84', dark: 'viz/snapchat/84' },
} satisfies Record<string, { light: ProductPrimitive; dark: ProductPrimitive }>;

type ProductThemeToken = keyof typeof productTheme;

/**
 * The names components use today, each pointing at a Theme token. This layer exists only in code and shrinks as the
 * primitives move onto Theme names. Surfaces are `bg/*` (the cream page, sidebar and top bar are one `bg/base`; panels
 * and overlays are white). `fill/primary` is the solid cream of a box inside a panel; the state fills (hover, active,
 * selected) are translucent cream, so they read on the cream shell and on white panels alike. Status borders take their background, since the design has none.
 */
export const productRoles: Record<keyof typeof legacyRoles, ProductThemeToken> = {
  // `bg-background` means a white surface in about a hundred files today, so it stays on `bg/raised`; the cream
  // `bg/base` reaches the shell through the sidebar role until the recipes PR moves every page onto it.
  background: 'bg/raised',
  foreground: 'text/primary',
  card: 'bg/raised',
  'card-foreground': 'text/primary',
  popover: 'bg/overlay',
  'popover-foreground': 'text/primary',
  muted: 'fill/primary',
  'muted-foreground': 'text/tertiary',
  'subtle-foreground': 'text/secondary',
  'neutral-fill': 'fill/neutral',
  accent: 'fill/hover',
  'accent-foreground': 'text/primary',

  primary: 'brand/default',
  'primary-foreground': 'text/inverse',
  secondary: 'fill/active',
  'secondary-foreground': 'text/primary',
  destructive: 'status/danger-fg',
  'destructive-foreground': 'text/inverse',

  border: 'border/default',
  input: 'border/default',
  'control-off': 'fill/control-off',
  'control-on-disabled': 'fill/control-on-disabled',
  'control-off-disabled': 'fill/control-off-disabled',
  ring: 'border/focus',

  success: 'status/success-fg',
  'success-subtle': 'status/success-bg',
  'success-border': 'status/success-bg',
  warning: 'status/warning-fg',
  'warning-subtle': 'status/warning-bg',
  'warning-border': 'status/warning-bg',
  danger: 'status/danger-fg',
  'danger-subtle': 'status/danger-bg',
  'danger-border': 'status/danger-bg',
  info: 'status/info-fg',
  'info-subtle': 'status/info-bg',
  'info-border': 'status/info-bg',

  link: 'text/link',
  'row-selected': 'fill/selected',
  'danger-solid': 'status/danger-solid',
  tooltip: 'bg/inverse',
  'tooltip-foreground': 'text/inverse',

  'sidebar-background': 'bg/base',
  'sidebar-foreground': 'text/primary',
  'sidebar-accent': 'fill/active',
  'sidebar-accent-foreground': 'text/primary',
  'sidebar-border': 'border/default',
  'sidebar-ring': 'border/focus',
};

/** Collection `Scale`, in px. Spacing steps are Tailwind's (`spacing/2` is `p-2`, 8px); Figma writes `1.5` as `1-5`. */
export const productRadius = {
  'radius/none': 0,
  'radius/xs': 2,
  'radius/sm': 4,
  'radius/md': 6,
  'radius/lg': 8,
  'radius/xl': 12,
  'radius/2xl': 16,
  'radius/full': 9999,
} satisfies Record<string, number>;

export const productSpacing = {
  'spacing/0-5': 2,
  'spacing/1': 4,
  'spacing/1-5': 6,
  'spacing/2': 8,
  'spacing/3': 12,
  'spacing/4': 16,
  'spacing/6': 24,
  'spacing/8': 32,
} satisfies Record<string, number>;

/**
 * Collection `Scale`, sizes in px: control heights (buttons, inputs, selects), icon sizes and the shell's fixed
 * dimensions. Read in code as `var(--size-control-md)`.
 */
export const productSizes = {
  'size/control-sm': 28,
  'size/control-md': 32,
  'size/control-lg': 36,
  'size/icon-sm': 12,
  'size/icon-md': 16,
  'size/icon-lg': 20,
  'size/row': 40,
  'size/header': 40,
  'size/shell-bar': 56,
  'size/page-gutter': 12,
  'size/sidebar': 240,
  'size/sidebar-collapsed': 56,
} satisfies Record<string, number>;

/**
 * What each kind of box rounds to, as in the key screens: surfaces (cards, tables, dialogs) and controls (buttons,
 * inputs) are square, items inside them (chips, badges, menu and nav items) take 4px. They drive Tailwind's
 * `rounded-lg`, `rounded-md` and `rounded-sm`, the classes the primitives already pick by that same role. An item
 * drawn larger than a chip (a platform tile, an account avatar) takes `item-lg`, `item-xl`, `item-2xl` or `item-3xl` so its
 * corner keeps the same proportion as the app icon inside it.
 */
export const productRadiusRoles = {
  'radius/surface': 'radius/none',
  'radius/control': 'radius/none',
  'radius/item-sm': 'radius/xs',
  'radius/item': 'radius/sm',
  'radius/item-lg': 'radius/md',
  'radius/item-xl': 'radius/lg',
  'radius/item-2xl': 'radius/xl',
  'radius/item-3xl': 'radius/2xl',
} satisfies Record<string, keyof typeof productRadius>;

/** Effect styles `shadow/*`: offset, blur and spread in px, coloured by the Theme's `shadow/color`. Only overlays cast one. */
export const productShadows = {
  'shadow/sm': { y: 1, blur: 2, spread: 0 },
  'shadow/md': { y: 2, blur: 4, spread: -1 },
  'shadow/lg': { y: 4, blur: 8, spread: -2 },
} satisfies Record<string, { y: number; blur: number; spread: number }>;

/**
 * Workaround: pages still name the old look's small sizes (`text-xs`, `text-2xs`, `text-caption`), and every one of
 * them reads at the 14px base. They go once page code names the `type-*` styles instead.
 */
const productSmallTextSizes = {
  'text-xs': '0.875rem',
  'text-xs--line-height': 'calc(20 / 14)',
  'text-2xs': '0.875rem',
  'text-caption': '0.875rem',
} satisfies Record<string, string>;

/**
 * Text styles, by category and size as in Figma (`body/12` is 12px on a 16px line). Each is a `type-<category>-<size>`
 * utility in code (`type-body-12`), generated by `tokens:build`. Colour is not part of a style: it comes from the
 * Theme's `text/*`.
 */
export const productTypeStyles = {
  'heading/24': { family: 'sans', weight: 500, size: 24, lineHeight: 28 },
  'heading/16': { family: 'sans', weight: 500, size: 16, lineHeight: 24 },
  'heading/14': { family: 'sans', weight: 500, size: 14, lineHeight: 20 },
  'body/14': { family: 'sans', weight: 400, size: 14, lineHeight: 20 },
  'label/14': { family: 'sans', weight: 500, size: 14, lineHeight: 20 },
  'body/12': { family: 'sans', weight: 400, size: 12, lineHeight: 16 },
  'label/12': { family: 'sans', weight: 500, size: 12, lineHeight: 16 },
  'pixel/16': { family: 'pixel', weight: 500, size: 16, lineHeight: 24 },
  'pixel/14': { family: 'pixel', weight: 500, size: 14, lineHeight: 20 },
  'pixel/12': { family: 'pixel', weight: 500, size: 12, lineHeight: 16 },
  'eyebrow/12': { family: 'pixel', weight: 500, size: 12, lineHeight: 16, uppercase: true },
  'mono/14': { family: 'mono', weight: 400, size: 14, lineHeight: 20 },
  'mono/12': { family: 'mono', weight: 400, size: 12, lineHeight: 16 },
} satisfies Record<string, TypeStyle>;

/**
 * Which text style each `type-*` role in `app/globals.css` takes. Like `productRoles`, this layer
 * exists only in code and goes away as pages name the style directly.
 */
export const productTypeRoles = {
  'type-display': 'heading/24',
  'type-metric': 'heading/24',
  'type-page-title': 'pixel/14',
  'type-section-title': 'heading/14',
  'type-body': 'body/14',
  'type-label': 'label/14',
  'type-caption': 'body/14',
  'type-eyebrow': 'eyebrow/12',
  'type-data-label': 'eyebrow/12',
  'type-mono': 'mono/14',
} satisfies Record<string, keyof typeof productTypeStyles>;

function themeTokenCssVar(token: string): string {
  return `--${token.replaceAll('/', '-')}`;
}

function resolvePrimitive(name: ProductPrimitive): string {
  const [hex, alpha] = productPrimitives[name].split('/');
  return alpha === undefined ? hexToHslTriplet(hex) : `${hexToHslTriplet(hex)} / ${Number(alpha) / 100}`;
}

function themeFor(mode: 'light' | 'dark'): Record<string, string> {
  return Object.fromEntries(
    Object.entries(productTheme).map(([token, value]) => [themeTokenCssVar(token).slice(2), resolvePrimitive(value[mode])]),
  );
}

/** For `tokens:build`: the Theme's values per mode, and each role as an alias of its Theme variable. */
export const productColorTokens = {
  light: themeFor('light'),
  dark: themeFor('dark'),
  roles: Object.fromEntries(Object.entries(productRoles).map(([role, token]) => [role, `var(${themeTokenCssVar(token)})`])),
  scale: {
    ...Object.fromEntries(Object.entries(productSizes).map(([name, px]) => [themeTokenCssVar(name).slice(2), `${px}px`])),
    ...Object.fromEntries(Object.entries(productRadiusRoles).map(([role, step]) => [themeTokenCssVar(role).slice(2), `${productRadius[step]}px`])),
    ...Object.fromEntries(
      Object.entries(productShadows).map(([name, { y, blur, spread }]) => [themeTokenCssVar(name).slice(2), `0 ${y}px ${blur}px ${spread}px hsl(var(--shadow-color))`]),
    ),
    ...productSmallTextSizes,
  },
};

export const MOTION_PHASES = ['enter', 'exit'] as const;

/** Theme-independent values. */
export const scaleTokens = {
  radius: '0.5rem',
  // The sizes below Tailwind's `text-xs` (12px) that the dashboard leans on.
  'text-2xs': '10px',
  'text-caption': '11px',
  'motion-enter-duration': '200ms',
  'motion-exit-duration': '150ms',
  'motion-enter-ease': 'cubic-bezier(0.32, 0.72, 0, 1)',
  'motion-exit-ease': 'cubic-bezier(0.4, 0, 1, 1)',
} satisfies Record<string, string>;

/*
 * LEGACY: the pre-v2 base theme, the `:root` and `.dark` values every page without `data-look="v2"` reads. Each role
 * points at a primitive of `legacy-primitives.ts` per mode. Delete this block, and that file, once those pages move onto
 * the product tokens above. Under v2 every role is an alias of a Theme token (`productRoles`).
 */

interface ThemedToken {
  light: LegacyPrimitiveRef;
  dark: LegacyPrimitiveRef;
}

export const legacyRoles = {
  // Surfaces
  background: { light: 'white', dark: 'ink' },
  foreground: { light: 'charcoal', dark: 'cream' },
  card: { light: 'white', dark: 'ink-surface' },
  'card-foreground': { light: 'charcoal', dark: 'cream' },
  popover: { light: 'white', dark: 'ink-surface' },
  'popover-foreground': { light: 'charcoal', dark: 'cream' },
  muted: { light: 'cream', dark: 'white/6' },
  'muted-foreground': { light: 'charcoal-muted', dark: 'ink-muted' },
  // Between foreground and muted-foreground: table headers, small labels, ids. The base value (outside /dashboard) equals muted-foreground.
  'subtle-foreground': { light: 'charcoal-muted', dark: 'ink-muted' },
  'neutral-fill': { light: 'cream', dark: 'white/6' },
  accent: { light: 'cream', dark: 'white/6' },
  'accent-foreground': { light: 'charcoal', dark: 'cream' },

  // Actions
  primary: { light: 'charcoal', dark: 'cream' },
  'primary-foreground': { light: 'white', dark: 'ink' },
  secondary: { light: 'cream', dark: 'white/6' },
  'secondary-foreground': { light: 'charcoal', dark: 'cream' },
  destructive: { light: 'red-42', dark: 'red-42' },
  'destructive-foreground': { light: 'white', dark: 'white' },

  // Lines and focus
  border: { light: 'cream-muted', dark: 'ink-border' },
  input: { light: 'cream-muted', dark: 'ink-border' },
  'control-off': { light: 'charcoal-muted', dark: 'charcoal-muted' },
  'control-on-disabled': { light: 'charcoal/45', dark: 'cream/60' },
  'control-off-disabled': { light: 'charcoal-muted/45', dark: 'charcoal-muted/60' },
  ring: { light: 'charcoal', dark: 'ink-muted' },

  // Status: one shade per theme; the fill and border are that shade at an alpha.
  success: { light: 'green-24', dark: 'green-67' },
  'success-subtle': { light: 'green-24/12', dark: 'green-67/12' },
  'success-border': { light: 'green-24/30', dark: 'green-67/30' },
  warning: { light: 'amber-37', dark: 'amber-65' },
  'warning-subtle': { light: 'amber-37/12', dark: 'amber-65/12' },
  'warning-border': { light: 'amber-37/30', dark: 'amber-65/30' },
  danger: { light: 'red-42', dark: 'red-82' },
  'danger-subtle': { light: 'red-42/12', dark: 'red-82/12' },
  'danger-border': { light: 'red-42/30', dark: 'red-82/30' },
  info: { light: 'sky-32', dark: 'sky-74' },
  'info-subtle': { light: 'sky-32/12', dark: 'sky-74/12' },
  'info-border': { light: 'sky-32/30', dark: 'sky-74/30' },

  link: { light: 'sky-32', dark: 'sky-74' },
  'row-selected': { light: 'coral/5', dark: 'coral/8' },
  'danger-solid': { light: 'red-42', dark: 'red-42' },
  // Tooltips stay dark in both themes.
  tooltip: { light: 'ink', dark: 'ink' },
  'tooltip-foreground': { light: 'white', dark: 'white' },

  // Sidebar
  'sidebar-background': { light: 'cream', dark: 'ink-surface' },
  'sidebar-foreground': { light: 'charcoal', dark: 'cream' },
  'sidebar-accent': { light: 'charcoal/6', dark: 'white/6' },
  'sidebar-accent-foreground': { light: 'charcoal', dark: 'cream' },
  'sidebar-border': { light: 'cream-muted', dark: 'ink-border' },
  'sidebar-ring': { light: 'charcoal', dark: 'ink-muted' },
} satisfies Record<string, ThemedToken>;

type LegacyRole = keyof typeof legacyRoles;

/** The legacy roles resolved to HSL values ("0 0% 98%", "163 94% 24% / 0.12"), which Tailwind wraps as `hsl(var(--x))`. */
export const legacyColorTokens = Object.fromEntries(
  Object.entries(legacyRoles).map(([name, token]) => [name, { light: resolveLegacyPrimitiveRef(token.light), dark: resolveLegacyPrimitiveRef(token.dark) }]),
) as Record<LegacyRole, { light: string; dark: string }>;
