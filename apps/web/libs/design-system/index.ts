/**
 * Zernio Design System – public barrel export.
 *
 * Usage:
 *   import { colors, typography, shadows } from "@/libs/design-system";
 */

export { colors, typography, spacing, radii, shadows, transitions } from "./tokens";
export { cn } from "./cn";
export { styles } from "./styles";
export {
  legacyColorTokens,
  legacyRoles,
  productColorTokens,
  productPrimitives,
  productRadius,
  productRadiusRoles,
  productRoles,
  productShadows,
  productSizes,
  productSpacing,
  productTheme,
  productTypeRoles,
  productTypeStyles,
  scaleTokens,
} from "./product-tokens";
export { websiteCssTokens, websiteLayout, websitePrimitives, websiteRadiusRoles, websiteShadows, websiteTheme, websiteTypeStyles, type WebsiteThemeToken } from "./website-tokens";
export { renderTokensCss } from "./render-tokens-css";
export { hexToHslTriplet } from "./hex-to-hsl";
export { LEGACY_BRAND_PRIMITIVES, legacyPrimitives, resolveLegacyPrimitiveRef, type LegacyPrimitive, type LegacyPrimitiveRef } from "./legacy-primitives";
