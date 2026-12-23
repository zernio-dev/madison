/**
 * The website's design tokens, named one to one with the Figma file `Website` (page Foundations): the `Primitives`,
 * `Theme` (Light, and Dark for the dark bands, not a user dark mode; Dark takes the dashboard's dark neutrals), `Scale` and `Layout` variable collections, the
 * `shadow/*` effect styles and the `marketing/*` text styles. The website is its own design system, apart from the
 * product's (`product-tokens.ts`): a change made in that file is the same edit here. `pnpm tokens:build` turns
 * them into `app/product-tokens.css` under `data-surface="marketing"`.
 */

import { hexToHslTriplet } from './hex-to-hsl.ts';

/** `#RRGGBB`, or `#RRGGBB/N` for that colour at N% opacity. */
export const websitePrimitives = {
  white: '#FFFFFF',
  'cream/50': '#FAF9F8',
  'cream/100': '#F6F4F0',
  'cream/200': '#F0EFEB',
  'cream/300': '#E8E6E0',
  'cream/400': '#D9D8D3',
  'neutral/50': '#FAFAFA',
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
  'coral/tint': '#F8E5E1',
  'coral/500': '#EB3514',
  'coral/600': '#D12C0E',
  'coral/950': '#261514',
  'green/50': '#E3F4E9',
  'green/300': '#6EE7B7',
  'green/700': '#15803D',
  'green/950': '#0D2418',
  'alpha/100': '#000000/6',
  'alpha/200': '#000000/10',
  'alpha/400': '#000000/30',
  'cream-alpha/50': '#5C4425/3',
  'cream-alpha/100': '#5C4425/5',
  'white-alpha/50': '#FFFFFF/4',
  'white-alpha/100': '#FFFFFF/6',
} satisfies Record<string, string>;

type WebsitePrimitive = keyof typeof websitePrimitives;

export const websiteTheme = {
  'bg/page': { light: 'cream/50', dark: 'neutral/950' },
  'bg/card': { light: 'cream/100', dark: 'neutral/900' },
  'bg/card-strong': { light: 'cream/200', dark: 'neutral/900' },
  'bg/raised': { light: 'white', dark: 'neutral/900' },
  'bg/inverse': { light: 'neutral/800', dark: 'white' },

  'text/primary': { light: 'neutral/800', dark: 'neutral/50' },
  'text/secondary': { light: 'neutral/600', dark: 'neutral/300' },
  'text/tertiary': { light: 'neutral/500', dark: 'neutral/400' },
  'text/muted': { light: 'neutral/400', dark: 'neutral/500' },
  'text/inverse': { light: 'white', dark: 'neutral/800' },

  'border/subtle': { light: 'cream/200', dark: 'neutral/850' },
  'border/default': { light: 'cream/300', dark: 'neutral/750' },
  'border/strong': { light: 'cream/400', dark: 'neutral/750' },

  // The logo coral at every size, below WCAG AA on purpose: one coral per surface.
  'brand/default': { light: 'coral/500', dark: 'coral/500' },
  'brand/hover': { light: 'coral/600', dark: 'coral/600' },
  'brand/text': { light: 'coral/500', dark: 'coral/500' },
  'brand/subtle': { light: 'coral/tint', dark: 'coral/950' },

  'fill/primary': { light: 'cream/50', dark: 'neutral/950' },
  'fill/hover': { light: 'cream-alpha/50', dark: 'white-alpha/50' },
  'fill/selected': { light: 'cream-alpha/100', dark: 'white-alpha/100' },
  'fill/active': { light: 'cream-alpha/100', dark: 'white-alpha/100' },

  'status/success-fg': { light: 'green/700', dark: 'green/300' },
  'status/success-bg': { light: 'green/50', dark: 'green/950' },

  'shadow/color': { light: 'alpha/100', dark: 'alpha/400' },
} satisfies Record<string, { light: WebsitePrimitive; dark: WebsitePrimitive }>;

export type WebsiteThemeToken = keyof typeof websiteTheme;

/** Collection `Scale`. Spacing steps are Tailwind's own (`spacing/5` is `p-5`, 20px), so only the radius roles are emitted. */
export const websiteRadiusRoles = {
  'radius/surface': 0,
  'radius/control': 0,
  'radius/item': 4,
  'radius/item-lg': 6,
  'radius/tile': 12,
  'radius/tile-lg': 24,
} satisfies Record<string, number>;

/** Collection `Layout`, in px, per mode. Phone is the base value and Desktop applies from Tailwind's `lg`. */
export const websiteLayout = {
  'layout/content-width': { desktop: 1080, phone: 1080 },
  'layout/page-padding': { desktop: 32, phone: 24 },
  'layout/section-padding-x': { desktop: 32, phone: 20 },
  'layout/section-padding-y': { desktop: 40, phone: 40 },
  'layout/hero-padding-y': { desktop: 64, phone: 40 },
  'layout/closer-padding-y': { desktop: 80, phone: 80 },
} satisfies Record<string, { desktop: number; phone: number }>;

type ShadowLayer = { y: number; blur: number; spread: number };

/** Effect styles `shadow/*`, each layer coloured by the Theme's `shadow/color`. */
export const websiteShadows = {
  'shadow/sm': [{ y: 1, blur: 2, spread: 0 }],
  'shadow/md': [{ y: 2, blur: 4, spread: -1 }, { y: 4, blur: 12, spread: -2 }],
  'shadow/lg': [{ y: 4, blur: 8, spread: -2 }, { y: 12, blur: 24, spread: -4 }],
  'shadow/xl': [{ y: 8, blur: 16, spread: -4 }, { y: 24, blur: 48, spread: -8 }],
} satisfies Record<string, ShadowLayer[]>;

export type TypeStyle = { family: 'sans' | 'mono' | 'pixel'; weight: number; size: number; lineHeight: number; tracking?: string; uppercase?: boolean };

/**
 * Text styles `marketing/*`, each a `type-marketing-<category>-<size>` utility (`type-marketing-display-64`). Colour
 * is not part of a style: it comes from the Theme's `text/*`.
 */
export const websiteTypeStyles = {
  'marketing/display/64': { family: 'sans', weight: 500, size: 64, lineHeight: 72, tracking: '-0.03em' },
  'marketing/heading/24': { family: 'sans', weight: 500, size: 24, lineHeight: 32 },
  'marketing/heading/16': { family: 'sans', weight: 500, size: 16, lineHeight: 24 },
  'marketing/body/18': { family: 'sans', weight: 400, size: 18, lineHeight: 28 },
  'marketing/body/16': { family: 'sans', weight: 400, size: 16, lineHeight: 24 },
  'marketing/body/14': { family: 'sans', weight: 400, size: 14, lineHeight: 20 },
  'marketing/body/12': { family: 'sans', weight: 400, size: 12, lineHeight: 16 },
  'marketing/label/18': { family: 'sans', weight: 500, size: 18, lineHeight: 24 },
  'marketing/label/14': { family: 'sans', weight: 500, size: 14, lineHeight: 20 },
  'marketing/label/12': { family: 'sans', weight: 500, size: 12, lineHeight: 16 },
  // Geist Pixel ships one weight (500); Figma names it Regular.
  'marketing/pixel/18': { family: 'pixel', weight: 500, size: 18, lineHeight: 24 },
  'marketing/pixel/16': { family: 'pixel', weight: 500, size: 16, lineHeight: 24 },
  'marketing/pixel/14': { family: 'pixel', weight: 500, size: 14, lineHeight: 20, uppercase: true },
  'marketing/mono/16': { family: 'mono', weight: 400, size: 16, lineHeight: 24 },
  'marketing/mono/14': { family: 'mono', weight: 400, size: 14, lineHeight: 24 },
  'marketing/mono/12': { family: 'mono', weight: 400, size: 12, lineHeight: 16 },
} satisfies Record<string, TypeStyle>;

const cssVar = (token: string) => token.replaceAll('/', '-');

function resolvePrimitive(name: WebsitePrimitive): string {
  const [hex, alpha] = websitePrimitives[name].split('/');
  return alpha === undefined ? hexToHslTriplet(hex) : `${hexToHslTriplet(hex)} / ${Number(alpha) / 100}`;
}

function themeFor(mode: 'light' | 'dark'): Record<string, string> {
  return Object.fromEntries(Object.entries(websiteTheme).map(([token, value]) => [cssVar(token), resolvePrimitive(value[mode])]));
}

function shadowValue(layers: ShadowLayer[]): string {
  return layers.map(({ y, blur, spread }) => `0 ${y}px ${blur}px ${spread}px hsl(var(--shadow-color))`).join(', ');
}

function layoutFor(mode: 'desktop' | 'phone'): Record<string, string> {
  return Object.fromEntries(Object.entries(websiteLayout).map(([token, value]) => [cssVar(token), `${value[mode]}px`]));
}

/** For `tokens:build`: the Theme per mode, the scale and shadows, and the layout per breakpoint, as CSS variables. */
export const websiteCssTokens = {
  light: themeFor('light'),
  dark: themeFor('dark'),
  scale: {
    ...Object.fromEntries(Object.entries(websiteRadiusRoles).map(([role, px]) => [cssVar(role), `${px}px`])),
    ...Object.fromEntries(Object.entries(websiteShadows).map(([name, layers]) => [cssVar(name), shadowValue(layers)])),
  },
  layoutPhone: layoutFor('phone'),
  layoutDesktop: layoutFor('desktop'),
};
