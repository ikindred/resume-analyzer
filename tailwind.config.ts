import type { Config } from "tailwindcss";

/** Semantic colors read CSS variables (app/globals.css) so dark mode flips values, not classes. */
const v = (name: string): string => `rgb(var(--${name}) / <alpha-value>)`;

const config: Config = {
  darkMode: "class",
  content: [
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        // Brand ink: sidebar and nav surfaces. Identical in light and dark.
        ink: { DEFAULT: "#0B1B2E", 800: "#16304D", 700: "#122842" },
        ground: v("ground"),
        surface: v("surface"),
        fg: v("fg"),
        body: v("body"),
        muted: v("muted"),
        line: { DEFAULT: v("line"), strong: v("line-strong") },
        divider: v("divider"),
        subtle: v("subtle"),
        track: v("track"),
        primary: { DEFAULT: v("primary"), fg: v("on-primary") },
        accent: {
          DEFAULT: v("accent"),
          text: v("accent-text"),
          soft: v("accent-soft"),
          deep: v("accent-deep"),
        },
        gate: { DEFAULT: v("gate"), soft: v("gate-soft"), text: v("gate-text") },
        ok: { soft: v("ok-soft"), text: v("ok-text") },
        info: { soft: v("info-soft"), text: v("info-text") },
        danger: { soft: v("danger-soft"), text: v("danger-text") },
      },
      fontFamily: {
        sans: ["var(--font-inter)", "Inter", "system-ui", "sans-serif"],
        display: ["var(--font-display)", "Space Grotesk", "Inter", "sans-serif"],
      },
      borderRadius: {
        card: "14px",
        control: "10px",
      },
    },
  },
  plugins: [],
};
export default config;
