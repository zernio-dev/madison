/**
 * Zernio Design System Tokens
 *
 * Single source of truth for the palette and the type.
 * These tokens feed:
 *   - tailwind.config.js  (the `colors` and `fontFamily` extensions)
 *   - app/product-tokens.css (CSS custom properties via `pnpm tokens:build`)
 *
 * The product/dashboard surface (`components/ui`, `libs/design-system/styles.ts`) shares
 * the palette but not the typography or layout rules below — it is monospace-first and
 * has its own shadcn primitives.
 *
 * Color names come directly from the Figma brand file.
 */

export const colors = {
  /**
   * Primary brand red-orange. Marketing uses only `DEFAULT` for text, icons, pills and buttons, below WCAG AA on
   * purpose so the brand reads as one tone across the site; `text` and `solid` are the AA shades the product and
   * docs use (`brand/text`, `brand/default`) and never appear on marketing (one coral per surface).
   */
  coral: {
    DEFAULT: "#EB3514",
    muted: "#E09282",
    /** The one coral tint behind coral content (pills, chips, icon tiles): the Website Theme's `brand/subtle`, opaque so it reads the same on any surface. */
    tint: "#F8E5E1",
    hover: "#D12C0E",
    text: "#C12C10",
    solid: "#E03313",
  },

  /** Deep maroon – dark-mode accents, headings on light backgrounds */
  burgundy: {
    DEFAULT: "#660202",
    muted: "#A57070",
  },

  /** Near-black neutral – body text, dark backgrounds */
  charcoal: {
    DEFAULT: "#2D2D2D",
    muted: "#6B6B6B",
  },

  /** Warm off-white – light backgrounds, cards */
  cream: {
    DEFAULT: "#F0EFEB",
    muted: "#D9D8D3",
  },

  /**
   * Inverted surface – for deliberately dark, full-bleed bands that break out of the light
   * page. Not a dark-mode theme: these are explicit colors, not `dark:` variants, and a
   * page opts in per section rather than per user preference.
   */
  ink: {
    DEFAULT: "#0F0F10", // section background
    surface: "#151516", // cards / terminals sitting on it
    border: "#212122", // borders, dividers, pills
    muted: "#D4D4D4", // secondary text on dark
  },

  /** Pure white – text on ink, card backgrounds on cream */
  white: "#FFFFFF",
} as const;

export const typography = {
  /**
   * Two stacks, split by role. Geist is the default: `app/layout.tsx` loads `GeistSans`
   * and sets `font-sans` on the document, and each marketing page re-asserts `font-sans`
   * so it wins over the mono wrapper `styles.pageBase` applies.
   */
  fontFamily: {
    /** UI and copy: headings, body, buttons, nav links, cards. The default. */
    sans: [
      "var(--font-geist-sans)",
      "-apple-system",
      "BlinkMacSystemFont",
      "Segoe UI",
      "Roboto",
      "Helvetica Neue",
      "Arial",
      "sans-serif",
    ],
    /**
     * Technical chrome only: code and terminals, trust pills, section labels, nav menu
     * headings, footer column headings. Reach for it when the text should read as system
     * output or a label, never for prose.
     */
    mono: ["Menlo", "Consolas", "Monaco", "Liberation Mono", "Courier New", "monospace"],
  },

  /** Tailwind's scale. The marketing kit works in `xs`–`2xl`; headlines use `display`. */
  fontSize: {
    xs: ["0.75rem", { lineHeight: "1rem" }],
    sm: ["0.875rem", { lineHeight: "1.25rem" }],
    base: ["1rem", { lineHeight: "1.5rem" }],
    lg: ["1.125rem", { lineHeight: "1.75rem" }],
    xl: ["1.25rem", { lineHeight: "1.75rem" }],
    "2xl": ["1.5rem", { lineHeight: "2rem" }],
    "3xl": ["1.875rem", { lineHeight: "2.25rem" }],
    "4xl": ["2.25rem", { lineHeight: "2.5rem" }],
    "5xl": ["3rem", { lineHeight: "1.15" }],
    "6xl": ["3.75rem", { lineHeight: "1.1" }],
    "7xl": ["4.5rem", { lineHeight: "1.05" }],
  } as Record<string, [string, { lineHeight: string }]>,

  /**
   * Headline steps for heroes and the closing CTA, one per breakpoint. They sit off the
   * scale above on purpose — set as arbitrary values so the three steps read as one ramp.
   * The centred hero (`HeroShell`) tops out at `lg`; the split hero (`HeroSplit`) stops at
   * 3.75rem because it only has half the width.
   */
  display: {
    base: "2.5rem", // 40px
    sm: "3.25rem", // 52px
    lg: "4rem", // 64px
  },

  /** Line heights for the display steps: tight, and set as a ratio rather than a length. */
  displayLeading: {
    /** Centred hero and final CTA. */
    tight: "1.08",
    /** Split hero, which runs shorter lines. */
    base: "1.1",
  },

  /**
   * Negative tracking is part of the look: the bigger the type, the tighter it sets.
   * Body copy at default tracking, everything above it pulled in.
   */
  tracking: {
    display: "-0.035em", // centred hero h1, final CTA h2
    hero: "-0.03em", // split hero h1, trust bar label
    heading: "-0.02em", // section h2 and h3
    body: "-0.01em", // long copy on ink, pricing rows
  },

  /**
   * Four weights, no more. Body copy rests at `normal`; `medium` carries lead paragraphs,
   * CTAs and nav links; `semibold` every heading; `bold` the mono labels and pills.
   */
  fontWeight: {
    normal: "400",
    medium: "500",
    semibold: "600",
    bold: "700",
  },
} as const;

export const spacing = {
  /** Page-level horizontal padding – `Container`'s `px-6 lg:px-8`. */
  pagePx: "1.5rem", // 24px – mobile
  pagePxLg: "2rem", // 32px – desktop
  /** Max content width – `Container`'s `max-w-[1080px]`. Every section wraps in it. */
  maxWidth: "67.5rem", // 1080px
  /** Section vertical padding – `py-10 lg:py-16`. The closing CTA is the one at `py-20`. */
  sectionPy: "2.5rem", // 40px
  sectionPyLg: "4rem", // 64px
} as const;

export const spacingFromLg = {
  pagePx: "4rem",
  sectionGap: "7rem",
} as const;

/**
 * `tailwind.config.js` does not override `borderRadius`, so each key here is the Tailwind
 * utility of the same name and these are the values that actually render.
 */
export const radii = {
  md: "0.375rem", // 6px  – chips, tags
  lg: "0.5rem", // 8px  – inputs, small cards, case-study badges
  xl: "0.75rem", // 12px – CTA buttons, media panels
  "2xl": "1rem", // 16px – icon tiles, price cards
  /** 24px – the bordered sheet's corners (`rounded-t-[24px]`), above Tailwind's scale. */
  sheet: "1.5rem",
  full: "9999px", // pills, avatars, nav links
} as const;

export const shadows = {
  sm: "0 1px 2px 0 rgba(0, 0, 0, 0.05)",
  md: "0 4px 6px -1px rgba(0, 0, 0, 0.07), 0 2px 4px -2px rgba(0, 0, 0, 0.05)",
  lg: "0 10px 15px -3px rgba(0, 0, 0, 0.08), 0 4px 6px -4px rgba(0, 0, 0, 0.04)",
  xl: "0 20px 25px -5px rgba(0, 0, 0, 0.08), 0 8px 10px -6px rgba(0, 0, 0, 0.04)",
  /** Colored glow for primary CTAs */
  glow: "0 0 20px rgba(235, 53, 20, 0.3)",
} as const;

/**
 * State changes (hover, focus, open/close). Page-load and scroll choreography is not here.
 */
export const transitions = {
  /** The system easing. Departing from it needs a reason the choreography can name. */
  ease: "cubic-bezier(0.4, 0, 0.2, 1)",
  fast: "150ms cubic-bezier(0.4, 0, 0.2, 1)",
  base: "200ms cubic-bezier(0.4, 0, 0.2, 1)",
  slow: "300ms cubic-bezier(0.4, 0, 0.2, 1)",
} as const;
