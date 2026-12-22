import colors from "tailwindcss/colors";

// Light editorial theme. Existing utility names are kept so every page picks it up.
// Amber, red and emerald are inverted so their dark-tone text and fills read on a light surface.
const invert = (scale) => ({
  50: scale[950],
  100: scale[900],
  200: scale[800],
  300: scale[700],
  400: scale[600],
  500: scale[500],
  600: scale[400],
  700: scale[300],
  800: scale[200],
  900: scale[100],
  950: scale[50],
});

/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Inter", "ui-sans-serif", "system-ui", "Segoe UI", "Roboto", "sans-serif"],
      },
      borderRadius: {
        card: "14px",
      },
      boxShadow: {
        card: "0 1px 2px rgba(30,28,26,0.04), 0 10px 28px -14px rgba(30,28,26,0.14)",
        "card-hover": "0 2px 4px rgba(30,28,26,0.05), 0 18px 36px -14px rgba(30,28,26,0.20)",
      },
      colors: {
        // Brand tokens from the Maya Lind bento prompt.
        chip: "#EFEDE9",
        live: "#3BC45E",
        hairline: "rgba(0,0,0,0.07)",
        // Neutrals: 950 is the warm light page, 900 the white card, 50/100 the ink.
        slate: {
          50: "#111111",
          100: "#161616",
          200: "#222222",
          300: "#3A3A3A",
          400: "#555555",
          500: "#6E6E6E",
          600: "#8A8A8A",
          700: "#DADADA",
          800: "#EAE8E4",
          900: "#FFFFFF",
          950: "#F6F5F2",
        },
        // Single red accent (buttons, links, focus), matching the storefront reference.
        sky: {
          50: "#FDECEA",
          100: "#FBD5D1",
          200: "#F7AAA3",
          300: "#B3261E",
          400: "#E8473B",
          500: "#E03A2E",
          600: "#D3322A",
          700: "#A8271F",
          800: "#7A1D17",
          900: "#4E120E",
          950: "#2A0806",
        },
        amber: invert(colors.amber),
        red: invert(colors.red),
        emerald: invert(colors.emerald),
      },
    },
  },
  plugins: [],
};
