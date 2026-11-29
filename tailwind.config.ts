import type { Config } from "tailwindcss";

const config: Config = {
  // Abeer, 2026-11-29: switched from the unused `["class"]` strategy to
  // a custom selector string (supported since Tailwind 3.4) keyed off
  // `data-theme="dark"` on <html> — matches the theme system in
  // src/lib/theme.ts exactly, so `dark:` utilities work the moment that
  // attribute is set, with no separate `.dark` class needed anywhere.
  darkMode: ["selector", '[data-theme="dark"]'],
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        background: "var(--background)",
        foreground: "var(--foreground)",
        // Abeer, 2026-11-29: `accent` keeps its EXISTING role as the
        // app's one interactive/brand color (every existing
        // text-accent/bg-accent/10/border-accent/ring-accent call site)
        // — now backed by a CSS variable (globals.css) instead of a
        // static hex, so it's blue in light mode and a lighter blue in
        // dark mode automatically, and still supports opacity modifiers
        // (bg-accent/10) via the rgb(<var> / <alpha-value>) form.
        accent: {
          DEFAULT: "rgb(var(--primary-rgb) / <alpha-value>)",
          light: "var(--primary-hover)",
          dark: "var(--primary-hover)",
        },
        // New: the spec's secondary yellow accent — a separate color key
        // so nothing existing silently turns yellow.
        highlight: {
          DEFAULT: "rgb(var(--highlight-rgb) / <alpha-value>)",
          strong: "var(--highlight-strong)",
        },
        success: "rgb(var(--success-rgb) / <alpha-value>)",
        danger: "rgb(var(--danger-rgb) / <alpha-value>)",
        warning: "rgb(var(--warning-rgb) / <alpha-value>)",
        info: "rgb(var(--info-rgb) / <alpha-value>)",
      },
      fontFamily: {
        sans: ["var(--font-inter)", "system-ui", "sans-serif"],
      },
      backdropBlur: {
        xs: "2px",
      },
      borderRadius: {
        xl: "var(--radius-xl)",
        lg: "var(--radius-lg)",
        md: "var(--radius-md)",
        sm: "var(--radius-sm)",
        pill: "var(--radius-pill)",
      },
      boxShadow: {
        glass: "var(--glass-shadow)",
        "glass-sm": "0 4px 16px 0 rgba(0, 0, 0, 0.25)",
        glow: "0 0 24px 0 rgba(139, 92, 246, 0.35)",
      },
      keyframes: {
        shimmer: {
          "0%": { backgroundPosition: "-1000px 0" },
          "100%": { backgroundPosition: "1000px 0" },
        },
        gradientShift: {
          "0%, 100%": { backgroundPosition: "0% 50%" },
          "50%": { backgroundPosition: "100% 50%" },
        },
      },
      animation: {
        shimmer: "shimmer 2.5s infinite linear",
        gradientShift: "gradientShift 18s ease infinite",
      },
    },
  },
  plugins: [],
};
export default config;
