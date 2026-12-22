import colors from "tailwindcss/colors";

// Light editorial theme. Existing utility names are kept so every page picks it up.
// Amber, red and emerald are inverted so their dark-tone text and fills read on a light surface.
const invert = (scale) => ({
  50: scale[950], 100: scale[900], 200: scale[800], 300: scale[700], 400: scale[600],
  500: scale[500], 600: scale[400], 700: scale[300], 800: scale[200], 900: scale[100], 950: scale[50],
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
        chip: "#E9E6E1",
        live: "#3BC45E",
        hairline: "rgba(0,0,0,0.07)",
        // Warm neutrals. 950 is the page, 900 the card, 100 the ink, 800 the hairline.
        slate: {
          50: "#161412",
          100: "#1E1C1A",
          200: "#2A2624",
          300: "#3A3633",
          400: "#57534E",
          500: "#77736E",
          600: "#8F8A84",
          700: "#D6D1CA",
          800: "#E2DED8",
          900: "#F5F3EF",
          950: "#EEECE8",
        },
        // One orange accent. Used under the old "sky" names for links, buttons and focus.
        sky: {
          50: "#FDF1EA",
          100: "#FBE0CE",
          200: "#F7C2A0",
          300: "#B9500E",
          400: "#D85A16",
          500: "#EE6A1F",
          600: "#C85010",
          700: "#A8430B",
          800: "#7F3308",
          900: "#5A2406",
          950: "#351503",
        },
        amber: invert(colors.amber),
        red: invert(colors.red),
        emerald: invert(colors.emerald),
      },
    },
  },
  plugins: [],
};
