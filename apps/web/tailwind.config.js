const { tailwindThemeExtension } = require("./libs/design-system/tailwind-theme.ts");

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./libs/**/*.{js,ts,jsx,tsx}",
    "./styles/globals.css",
  ],
  // Safelist platform colors to ensure they're always included in the CSS output
  safelist: [
    // Platform background colors
    'bg-black',
    'bg-[#0A66C2]',
    'bg-[#1877F2]',
    'bg-[#FF0000]',
    'bg-[#FF4500]',
    'bg-[#E60023]',
    'bg-[#1185fe]',
    'bg-[#26A5E4]',
    'bg-[#FFFC00]',
    'bg-[#4285F4]',
    // Platform text colors (for icons on backgrounds)
    'text-white',
    'text-black',
    // Platform standalone icon colors (light mode)
    'text-gray-800',
    'text-pink-600',
    'text-[#0A66C2]',
    'text-[#1877F2]',
    'text-[#CC0000]',
    'text-[#BD081C]',
    'text-[#0066CC]',
    'text-[#0088CC]',
    'text-[#FF4500]',
    'text-[#1A73E8]',
  ],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: tailwindThemeExtension.fontFamily,

      colors: {
        // Override Tailwind's default gray (which has a blue tint) with pure neutral grays
        // that match the theme's CSS variables (hue 0, saturation 0%)
        gray: {
          50: '#fafafa',
          100: '#f5f5f5',
          200: '#e5e5e5',
          300: '#d4d4d4',
          400: '#a3a3a3',
          500: '#737373',
          600: '#525252',
          700: '#404040',
          800: '#262626',
          900: '#171717',
          950: '#0a0a0a',
        },
        ...tailwindThemeExtension.colors,
      },

      // rounded-lg/md/sm follow the `radius` token; at 0.5rem they equal Tailwind's own 8/6/4px.
      borderRadius: {
        // The new look sets these per role (libs/design-system/product-tokens.ts); without it they fall back to --radius.
        lg: 'var(--radius-surface, var(--radius))',
        md: 'var(--radius-control, max(0px, calc(var(--radius) - 2px)))',
        sm: 'var(--radius-item, max(0px, calc(var(--radius) - 4px)))',
      },

      fontSize: tailwindThemeExtension.fontSize,

      backgroundImage: {
        gradient:
          "linear-gradient(60deg, #f79533, #f37055, #ef4e7b, #a166ab, #5073b8, #1098ad, #07b39b, #6fba82)",
        // Zernio brand gradient: coral to burgundy
        "brand-gradient": "linear-gradient(135deg, #EB3514, #660202)",
      },

      boxShadow: tailwindThemeExtension.boxShadow,

      transitionDuration: tailwindThemeExtension.transitionDuration,
      transitionTimingFunction: tailwindThemeExtension.transitionTimingFunction,

      animation: {
        opacity: "opacity 0.25s ease-in-out",
        appearFromRight: "appearFromRight 300ms ease-in-out",
        wiggle: "wiggle 1.5s ease-in-out infinite",
        popup: "popup 0.25s ease-in-out",
        shimmer: "shimmer 3s ease-out infinite alternate",
        "fade-in-blur": "fadeInBlur 0.6s ease-out both",
        "fade-in-scale": "fadeInScale 0.5s ease-out both",
        "fade-in-up": "fadeInUp 0.5s ease-out both",
        "robot-nod": "robotNod 0.55s ease-in-out",
        // A voice waveform's bars on a live call. Runs for as long as the call is up, so the
        // form is never caught sitting still. Callers stagger it per bar with
        // `animation-delay`; without that the row moves as one and reads as a wave.
        waveform: "waveform 1.1s ease-in-out infinite",
        // A voice note played on repeat: the playhead crosses, holds at the end for a beat so
        // the note reads as finished, then starts over.
        "voice-playback": "voice-playback 8s linear infinite",
        // A strip of content looping past. It travels half its own width, so the strip has
        // to be repeated copies of one run: at the end of the cycle the second half sits
        // exactly where the first started and the jump back is invisible. Slow on purpose —
        // it's there to be read, not noticed.
        //
        // The direction rides in the shorthand rather than a separate
        // `animation-direction` utility: the shorthand resets it, and under a variant like
        // `motion-safe` it is emitted last and wins, leaving both strips going one way.
        marquee: "marquee 40s linear infinite",
        "marquee-reverse": "marquee 40s linear infinite reverse",
      },
      keyframes: {
        waveform: {
          "0%, 100%": { transform: "none" },
          "50%": { transform: "scaleY(0.35)" },
        },
        "voice-playback": {
          "0%": { width: "0%" },
          "80%, 100%": { width: "100%" },
        },
        marquee: {
          "0%": { transform: "translateX(0)" },
          "100%": { transform: "translateX(-50%)" },
        },
        opacity: {
          "0%": { opacity: 0 },
          "100%": { opacity: 1 },
        },
        appearFromRight: {
          "0%": { opacity: 0.3, transform: "translate(15%, 0px);" },
          "100%": { opacity: 1, transform: "translate(0);" },
        },
        wiggle: {
          "0%, 20%, 80%, 100%": {
            transform: "rotate(0deg)",
          },
          "30%, 60%": {
            transform: "rotate(-2deg)",
          },
          "40%, 70%": {
            transform: "rotate(2deg)",
          },
          "45%": {
            transform: "rotate(-4deg)",
          },
          "55%": {
            transform: "rotate(4deg)",
          },
        },
        popup: {
          "0%": { transform: "scale(0.8)", opacity: 0.8 },
          "50%": { transform: "scale(1.1)", opacity: 1 },
          "100%": { transform: "scale(1)", opacity: 1 },
        },
        robotNod: {
          "0%, 100%": { transform: "rotate(0deg)" },
          "25%": { transform: "rotate(-9deg)" },
          "55%": { transform: "rotate(9deg)" },
          "80%": { transform: "rotate(-4deg)" },
        },
        shimmer: {
          "0%": { backgroundPosition: "0 50%" },
          "50%": { backgroundPosition: "100% 50%" },
          "100%": { backgroundPosition: "0% 50%" },
        },
      },
    },
  },
  plugins: [require("@tailwindcss/typography")],
};
