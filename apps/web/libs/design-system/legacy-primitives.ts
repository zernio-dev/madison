import { hexToHslTriplet } from './hex-to-hsl.ts';
import { colors } from './tokens.ts';

/**
 * LEGACY: the raw colours of the pre-v2 base theme, which the `legacyRoles` block of `product-tokens.ts` points at.
 * Deleted with that block once the pages without `data-look="v2"` move onto the product tokens.
 */

const brand = {
  coral: colors.coral.DEFAULT,
  'coral-muted': colors.coral.muted,
  burgundy: colors.burgundy.DEFAULT,
  'burgundy-muted': colors.burgundy.muted,
  charcoal: colors.charcoal.DEFAULT,
  'charcoal-muted': colors.charcoal.muted,
  cream: colors.cream.DEFAULT,
  'cream-muted': colors.cream.muted,
  ink: colors.ink.DEFAULT,
  'ink-surface': colors.ink.surface,
  'ink-border': colors.ink.border,
  'ink-muted': colors.ink.muted,
  white: colors.white,
};

const scales = {
  'green-24': '163 94% 24%',
  'green-67': '156 72% 67%',
  'amber-37': '26 90% 37%',
  'amber-65': '46 97% 65%',
  'red-42': '0 74% 42%',
  'red-82': '0 94% 82%',
  'sky-32': '201 96% 32%',
  'sky-74': '199 95% 74%',
};

export const legacyPrimitives: Record<keyof typeof brand | keyof typeof scales, string> = {
  ...(Object.fromEntries(Object.entries(brand).map(([name, hex]) => [name, hexToHslTriplet(hex)])) as Record<keyof typeof brand, string>),
  ...scales,
};

export type LegacyPrimitive = keyof typeof legacyPrimitives;

export const LEGACY_BRAND_PRIMITIVES = Object.keys(brand) as LegacyPrimitive[];

/** A primitive, optionally at an alpha percentage: `charcoal`, `green-24/12`. */
export type LegacyPrimitiveRef = LegacyPrimitive | `${LegacyPrimitive}/${number}`;

/** The HSL value a reference resolves to: `163 94% 24% / 0.12` for `green-24/12`. */
export function resolveLegacyPrimitiveRef(ref: LegacyPrimitiveRef): string {
  const [name, alpha] = ref.split('/') as [LegacyPrimitive, string | undefined];
  return alpha === undefined ? legacyPrimitives[name] : `${legacyPrimitives[name]} / ${Number(alpha) / 100}`;
}
